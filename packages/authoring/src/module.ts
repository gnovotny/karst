/**
 * The session's module surface: one source text + its derived normal form
 * (one normalization: the NF is both identity and execution).
 * Spans come from normalization's authored occurrences; ids come from
 * @karst/graph's blake3 merkle assignment. Guards are per-node subtree
 * hashes — exactly the node ids.
 */
import {
  classifyLiftRoot,
  memoLiftName,
  memoLiftNameForAdmittedNf,
  extendTemplateBinderEnv,
  handlerLiftName,
  isHandlerLiftRoot,
  NormalizeError,
  type ImportBinding,
} from "@karst/nf-transform";
import { isReservedCapabilitySpecifier } from "@karst/nf-transform/project";
import {
  childAt,
  childCount,
  forEachRuntimeChild,
  isRuntimeChild,
  someRuntimeChild,
  moduleStatements,
} from "@karst/nf-core";
import { NODE_ESM_INTRINSICS } from "@karst/app-host/publication";
import type {
  CapturePlan,
  CaptureSite,
  BodyDeclTarget,
  DeclKey,
  NormNode,
  NormNodeOf,
} from "@karst/nf-core";
import {
  ArrayLit,
  Arrow,
  Attr,
  Block,
  Call,
  CollectionDecl,
  ClassDecl,
  ComponentDecl,
  Element,
  Fragment,
  FuncDecl,
  FunctionLike,
  Ident,
  InlineServerCallableDecl,
  InlineServerFunction,
  MethodProp,
  ObjectLit,
  Prop,
  SpreadAttr,
  VarDecl,
} from "@karst/nf-core/nodes";
import {
  paramListBindingNames,
  analyzeClosure,
  canonicalClosureOccurrenceKey,
  closureAnalysisEnvironmentAt,
  ambientAuthorityPolicyForTop,
  buildDeclIndex,
  declarationLocalNames,
  declaredFunction,
  handlerBindTargetDecision,
  IrError,
  jsxHandlerSite,
  isServerModuleExport,
  isServerTierFunction,
  platformAttrSlotOf,
  platformSlotOf,
  resolvedImportLocalPredicate,
  solidPrimitiveImportFacts,
  isQueryDecl,
  nativeDataDeclarationParts,
  lexicalBindingsForChild,
  resolveBinding,
  retainedServerCallableParts,
  type DeclIndex,
  type ClosureAnalysisResult,
  type ClosureExecutorPlacement,
} from "@karst/nf-core";

import {
  ComponentGateError,
  enforceComponentBodyGates,
  throwAsAdmissionError,
} from "./component-instances";
import {
  elementBindingRefusalDiagnostic,
  liftedNodeAdmissionDiagnostic,
  ViewStateError,
} from "./diagnostics";

export interface NodeSpan {
  readonly start: number;
  readonly end: number;
}

export interface DerivedModule {
  readonly source: string;
  readonly nf: NormNode;
  /** Top-level function name → source span. */
  readonly fnSpans: ReadonlyMap<string, NodeSpan>;
  /**
   * Top-level function name → NF subtree — the module's callable NAMESPACE,
   * both tiers. Readers asking a name question (collisions, op targeting,
   * inventory) want this one and are unaffected by the tier split; readers asking a
   * TIER question want one of the two partitions below.
   *
   * Measured before it was left whole: of the ~70 `fnNodes` reads, the tier-
   * sensitive ones are the publication surface and the client gate. Narrowing
   * this map would have silently changed the answer for every namespace reader
   * — which is the defect class this leg keeps finding, not a fix for it.
   */
  readonly fnNodes: ReadonlyMap<string, NormNode>;
  /**
   * `"use server"`-selected top-level callables. Function directives contribute
   * their marked `FuncDecl`; module directives contribute the evaluated exported
   * `VarDecl` without unwrapping its initializer. Retained `InlineServerCallableDecl`
   * values join the same publication surface without changing representation.
   * These become `RouteEntry`s and module exports; module execution directives
   * later constrain whether the module route remains ESM-owned or becomes
   * NF-owned.
   */
  readonly serverTierFnNodes: ReadonlyMap<string, NormNode>;
  /**
   * Unmarked top-level functions — client handlers (inverts the
   * default). Gated by the capture chokepoint, projected as store handlers, and
   * NEVER externally addressable.
   */
  readonly clientHandlerNodes: ReadonlyMap<string, NormNode>;
  /** Resolved identity → authored function name. */
  readonly fnAuthoredNamesByRuntimeIdentity?: ReadonlyMap<string, string>;
  /** Event bindings extracted from element attributes; checkpoint text is authoritative. */
  readonly bindings: readonly DerivedBinding[];
  /**
   * Collection local binding → canonical declaration subtree. The retained
   * internal guard key is `#entity_<Name>`; storage identity is the separate
   * collection literal.
   */
  readonly entityNodes: ReadonlyMap<string, NormNode>;
  /** Top-level admitted server callable name → canonical InlineServerCallableDecl. */
  readonly serverFunctionNodes: ReadonlyMap<string, NormNode>;
  /** Top-level admitted live-query name → canonical QueryDecl. */
  readonly queryNodes: ReadonlyMap<string, NormNode>;
  /** Top-level class name → its ClassDecl. Members are not declarations of their own. */
  readonly classNodes: ReadonlyMap<string, NormNode>;
  /**
   * Positional component-owned live-query declaration identity → admitted
   * QueryDecl. Kept separate from the top-level name map: two component bodies
   * may legally use the same local query name.
   */
  readonly queryBodyNodes: ReadonlyMap<string, DerivedComponentBodyDeclaration>;
  /**
   * Top-level component-definition name → its NF subtree and hashed
   * export flag. `exported` is carried explicitly (it is hashed and WireModule v2
   * preserves it).
   */
  readonly componentNodes: ReadonlyMap<
    string,
    { readonly nf: NormNode; readonly exported: boolean }
  >;
  /** Component-definition name → source span (the parallel of `fnSpans`;
   *  edits a component body via `replaceFunctionBody` against this span). */
  readonly componentSpans: ReadonlyMap<string, NodeSpan>;
  /**
   * Derived-inline lifted nodes (rung 1.5): path-qualified identity
   * → projected `memo` (`__m_`) or `action` (`__h_`) node. Hash-keyed per
   * scope (same scope + same hash = ONE entry). Additive — never a parallel
   * declaration kind. Identity form:
   *   - top-level: `<path>#__m_|__h_<hash>` (file-scoped private)
   *   - component: `<definition>#__m_|__h_<hash>` (definition chain)
   */
  readonly liftedNodes: ReadonlyMap<string, LiftedNode>;
  /**
   * Lift-site NormNode → path-qualified lifted identity (Tier-0 `$ref`
   * projection for inline Arrow handlers). Keyed by the lift-site occurrence
   * (object identity within one derive pass), not bare content-id string —
   * identical content in different scopes must not collide (rung 1.5).
   */
  readonly liftedByContentId: ReadonlyMap<NormNode, string>;
  /** Exact prop/read expressions retained at their compiled evaluation site. */
  readonly retainedCompiledExpressions?: ReadonlySet<NormNode>;
  /** Exact immutable native source-fact admission result keyed by canonical owner/path/role. */
  readonly admittedClosures: ReadonlyMap<
    string,
    Extract<ClosureAnalysisResult, { readonly status: "admitted" }>
  >;
}

/**
 * A projected lifted handler (`action` under `__h_`) or memo (`memo`
 * under `__m_`) — ordinary graph-node semantics at derive.
 */
export interface LiftedNode {
  readonly kind: "memo" | "handler";
  /** Bare content-hash name (`__h_<64hex>` / `__m_<64hex>`). */
  readonly bareName: string;
  /** Path-qualified runtime identity. */
  readonly identity: string;
  /** Scope key for memo dedup (definition identity, or file path for top-level). */
  readonly scopeKey: string;
  /** The NF Arrow (handler) or expression (memo) that minted the identity. */
  readonly nf: NormNode;
  /** Canonical capture plan service admission validated for this lifted node. */
  readonly capturePlan: CapturePlan;
  /** Exact lexical/handler site supplied to that plan. */
  readonly captureSite: CaptureSite;
}

interface DerivedBinding {
  readonly view: string;
  readonly event: string;
  /** Store node id the event routes to — handler to invoke OR signal to write. */
  readonly routesTo: string;
}

interface DerivedComponentBodyDeclaration {
  readonly ownerId: string;
  readonly ownerName: string;
  readonly occurrence: string;
  readonly nf: NormNode;
}

export const guardKey = (fn: string): string => `#fn_${fn}`;
export const fnNameOf = (key: string): string | null =>
  key.startsWith("#fn_") ? key.slice(4) : null;

/** Guard key for an entity decl — the parallel of guardKey for functions (e.g.
 *  `#entity_Company`). */
export const entityGuardKey = (name: string): string => `#entity_${name}`;

/** Guard key for a server callable under its `path#name` declaration identity. */
export const serverFunctionGuardKey = (identity: string): string => `#server-function_${identity}`;

/** Guard key for a live query under its `path#name` declaration identity. */
export const queryGuardKey = (identity: string): string => `#query_${identity}`;

function componentBodyDeclarationKey(ownerId: string, occurrence: string): string {
  return `${ownerId}\0${occurrence}`;
}

/** Guard key for a top-level app-state declaration — the parallel of entityGuardKey
 *  under the `path#name` owner identity (`#decl_<identity>`). */
export const declGuardKey = (identity: string): string => `#decl_${identity}`;

/** KST_MODULE_DERIVATION_INVARIANT_BROKEN: an already-admitted normalized module failed an internal derivation
 * self-check — a builder defect, never authored-source fault (fail closed). */
function derivationInvariantBreak(message: string): Error {
  return Object.assign(new Error(message), {
    code: "KST_MODULE_DERIVATION_INVARIANT_BROKEN",
    fault: "system" as const,
  });
}

/**
 * Does this top-level VarDecl declare a collection after import provenance lowering?
 */
function isEntityDecl(node: NormNode): boolean {
  if (node.kind !== "VarDecl") return false;
  const init = VarDecl.init(node);
  return init !== undefined && CollectionDecl.is(init);
}

/**
 * The declared name where one is REQUIRED — entity, function and server-export
 * declarations are keyed by exactly one name. Refuses coded rather than
 * keying a map on a placeholder.
 */
function requireDeclIdent(node: NormNode, what: string): string {
  const name = varDeclName(node);
  if (name === null) {
    throw new IrError(
      "KST_MALFORMED_WIRE_INPUT",
      `${what} declaration name must be a bare identifier, not ${VarDecl.is(node) ? VarDecl.target(node).kind : `a ${node.kind}`}`,
    );
  }
  return name;
}

function varDeclName(node: NormNode): string | null {
  if (!VarDecl.is(node)) return null;
  const binder = VarDecl.target(node);
  return Ident.is(binder) ? Ident.name(binder) : null;
}

/** One authored top-level statement's source span (`getStart`..`end`, as normalization records it). */
export interface AuthoredStatementOccurrence {
  readonly start: number;
  readonly end: number;
  readonly occurrencePath: readonly number[];
}

/**
 * Top-level declaration spans from normalization's authored occurrences: callables by name
 * (`fnSpans`, both tiers) and component definitions (`componentSpans`). No parse.
 */
function declarationSpans(
  nf: NormNode,
  occurrences: readonly AuthoredStatementOccurrence[],
  callables: readonly ReadonlyMap<string, NormNode>[],
  componentNodes: ReadonlyMap<string, { readonly nf: NormNode }>,
): { fnSpans: Map<string, NodeSpan>; componentSpans: Map<string, NodeSpan> } {
  const spanAt = new Map<number, NodeSpan>();
  for (const row of occurrences) {
    if (row.occurrencePath.length !== 1) continue;
    const index = row.occurrencePath[0]!;
    if (!spanAt.has(index)) spanAt.set(index, { start: row.start, end: row.end });
  }
  const spanOf = new Map<NormNode, NodeSpan>();
  moduleStatements(nf).forEach((statement, index) => {
    const span = spanAt.get(index);
    if (span !== undefined) spanOf.set(statement, span);
  });
  const fnSpans = new Map<string, NodeSpan>();
  for (const nodes of callables) {
    for (const [name, node] of nodes) {
      const span = spanOf.get(node);
      if (span !== undefined) fnSpans.set(name, span);
    }
  }
  const componentSpans = new Map<string, NodeSpan>();
  for (const [name, component] of componentNodes) {
    const span = spanOf.get(component.nf);
    if (span !== undefined) componentSpans.set(name, span);
  }
  return { fnSpans, componentSpans };
}

/**
 * Single-module derivation from an already-normalized NF + its source text.
 * Shared by {@link derive} and {@link deriveProject} so project derive does not
 * re-hash: graph owns normalize/projectId; service walks derived surfaces once.
 *
 * The NF is already admitted: {@link deriveProject} normalizes it or admits the
 * whole project once (cross-file refs need the whole project for honest
 * re-lower), so this per-file walk never re-admits.
 *
 * @param path Module path — **required** (no default).
 * @param options.imports The module's import bindings (lift free-ref scope).
 */
export async function deriveModuleFromNorm(
  source: string,
  nf: NormNode,
  path: string,
  options?: {
    readonly imports?: ReadonlyArray<ImportBinding & { readonly resolved?: boolean }>;
    /** Canonical project index built by deriveProject after admission. */
    readonly declIndex?: DeclIndex;
    /** Exact type-namespace resolver built from the admitted project. */
    /**
     * Host-validated namespace roots deferred during capture
     * planning. This includes catalog components (`Input` inside
     * `Input.focus(r)`) and ambient roots that must reach authorityLint before
     * refusal. Structural predicate; never imports `@karst/catalog`.
     */
    readonly isCapabilityNamespace?: (name: string) => boolean;
    /** Exact admitted native Router query declarations rewritten by the query census. */
    readonly isNativeRouterQueryBinding?: (target: DeclKey) => boolean;
    /** Exact admitted native Router action declarations retained as authored values. */
    readonly isNativeRouterActionBinding?: (target: DeclKey) => boolean;
    /** Exact immutable census-authenticated component-body `useAction` invoker binding. */
    readonly isNativeRouterActionInvokerBinding?: (target: BodyDeclTarget) => boolean;
    /** Exact census-authenticated component-body `useAction` owner, including mutable declarations. */
    readonly isNativeRouterActionInvokerOwnerBinding?: (target: BodyDeclTarget) => boolean;
    /** Actual parser work owned by this source: lift-naming probes. */
    readonly observeParse?: () => void;
    /**
     * Normalization's authenticated authored occurrences for `nf`; the top-level statement rows
     * supply `fnSpans` and `componentSpans`.
     */
    readonly authoredOccurrences?: readonly AuthoredStatementOccurrence[];
    /** All project files' import facts so native primitive capture is owner-scoped. */
    readonly projectImports?: ReadonlyArray<{
      readonly path: string;
      readonly imports: ReadonlyArray<{
        readonly local: string;
        readonly imported: string;
        readonly specifier: string;
        readonly resolved?: boolean;
      }>;
    }>;
    /** Shared canonical retained roots and exact reached callable occurrences. */
    readonly canonicalRetainedClosures?: ReadonlyMap<
      string,
      Extract<
        ClosureAnalysisResult,
        {
          readonly status: "admitted";
          readonly disposition: "retained-compiled";
        }
      >
    >;
  },
): Promise<DerivedModule> {
  const fnNodes = new Map<string, NormNode>();
  const serverTierFnNodes = new Map<string, NormNode>();
  const clientHandlerNodes = new Map<string, NormNode>();
  const entityNodes = new Map<string, NormNode>();
  const serverFunctionNodes = new Map<string, NormNode>();
  const queryNodes = new Map<string, NormNode>();
  const classNodes = new Map<string, NormNode>();
  const queryBodyNodes = new Map<string, DerivedComponentBodyDeclaration>();
  const componentDeclNodes: NormNodeOf<"ComponentDecl">[] = [];
  const bindings: DerivedBinding[] = [];

  for (const child of moduleStatements(nf)) {
    if (FuncDecl.is(child)) {
      const name = FuncDecl.name(child);
      fnNodes.set(name, child);
      // Declared, never derived: the marker is read off the
      // declaration and nothing else is consulted.
      if (isServerTierFunction(child)) serverTierFnNodes.set(name, child);
      else clientHandlerNodes.set(name, child);
    } else if (isServerModuleExport(child)) {
      const name = requireDeclIdent(child, "server module export");
      serverTierFnNodes.set(name, child);
    } else if (ComponentDecl.is(child)) componentDeclNodes.push(child);
    else if (ClassDecl.is(child)) classNodes.set(ClassDecl.name(child), child);
    // `const name = () => …` stays an arrow and is the same client function by name.
    else if (VarDecl.is(child) && declaredFunction(child) !== undefined) {
      const name = requireDeclIdent(child, "function");
      fnNodes.set(name, child);
      clientHandlerNodes.set(name, child);
    }
    // An entity is a declaration IDENTITY: the registry is keyed by exactly one
    // name, so a pattern head has no answer and must not become a shared
    // `undefined` key. Normalization and wire admission refuse this KST_MALFORMED_WIRE_INPUT;
    // this walk does not re-admit.
    else if (isEntityDecl(child)) entityNodes.set(requireDeclIdent(child, "entity"), child);
    // InlineServerFunction cannot reach here (a module statement; the inline form is expression-only).
    else if (InlineServerCallableDecl.is(child)) {
      const parts = retainedServerCallableParts(child);
      if (parts === null) {
        throw derivationInvariantBreak(
          "derive: admitted InlineServerCallableDecl failed structural projection",
        );
      }
      serverFunctionNodes.set(parts.name, child);
      serverTierFnNodes.set(parts.name, child);
    } else if (isQueryDecl(child)) {
      const parts = nativeDataDeclarationParts(child);
      if (parts === null) {
        throw derivationInvariantBreak(
          "derive: admitted native query leaf failed structural projection",
        );
      }
      queryNodes.set(parts.name, child);
    }
  }

  // Component parameters retain their canonical annotation in NF. Installed
  // The checker checks the authored signature and its JSX callers at preparation.
  const componentNodes = new Map<string, { nf: NormNode; exported: boolean }>();
  if (componentDeclNodes.length > 0) {
    for (const child of componentDeclNodes) {
      const componentName = ComponentDecl.name(child);
      const exported = child.exported === true;
      const ownerId = moduleDeclarationId(path, componentName);
      componentNodes.set(componentName, { nf: child, exported });
      for (const bodyNode of Block.statements(ComponentDecl.body(child))) {
        // Native Router action roots are structural observations only. The
        // invocation/artifact projection is joined later, so do not place a
        // RouterServerActionDecl in the legacy invocation map.
        if (isQueryDecl(bodyNode)) {
          const query = nativeDataDeclarationParts(bodyNode);
          if (query === null) {
            throw derivationInvariantBreak(
              "derive: admitted native query body leaf failed structural projection",
            );
          }
          const key = componentBodyDeclarationKey(ownerId, query.name);
          if (queryBodyNodes.has(key)) {
            throw derivationInvariantBreak(
              `derive: duplicate component query position ${JSON.stringify([ownerId, query.name])}`,
            );
          }
          queryBodyNodes.set(key, {
            ownerId,
            ownerName: componentName,
            occurrence: query.name,
            nf: bodyNode,
          });
        }
      }
    }
  }

  const declIndex =
    options?.declIndex ??
    buildDeclIndex([
      {
        path,
        module: nf,
        imports: options?.imports ?? [],
      },
    ]);
  const fnAuthoredNamesByRuntimeIdentity = new Map<string, string>();
  for (const name of fnNodes.keys()) {
    const resolution = resolveBinding({ declIndex, modulePath: path }, name);
    if (resolution.status === "bound" && resolution.runtimeIdentity !== undefined) {
      fnAuthoredNamesByRuntimeIdentity.set(resolution.runtimeIdentity, name);
    }
  }

  // Component-body fail-closed gates (aliased ctx · prototype PropRead · server-fn handler). Runs after recognition so free-ref
  // and element walks see the full derived shape.
  try {
    enforceComponentBodyGates(nf);
  } catch (error) {
    if (error instanceof ComponentGateError) throwAsAdmissionError(error);
    throw error;
  }

  // Rung 1.5 — project derived-inline lifts into real memo/action nodes
  // (hash-keyed per scope; KST_INLINE_HANDLER_INVALID free-ref · KST_INLINE_HANDLER_ID_MISMATCH provenance fail-closed).
  const partialModule: Omit<
    DerivedModule,
    | "liftedNodes"
    | "liftedByContentId"
    | "retainedCompiledExpressions"
    | "admittedClosures"
    | "fnSpans"
    | "componentSpans"
    | "bindings"
  > & {
    bindings: DerivedBinding[];
  } = {
    source,
    nf,
    fnNodes,
    serverTierFnNodes,
    clientHandlerNodes,
    fnAuthoredNamesByRuntimeIdentity,
    bindings,
    entityNodes,
    serverFunctionNodes,
    queryNodes,
    classNodes,
    queryBodyNodes,
    componentNodes,
  };
  const { liftedNodes, liftedByContentId, retainedCompiledExpressions, admittedClosures } =
    await projectLiftedNodes(
      partialModule,
      path,
      declIndex,
      options?.canonicalRetainedClosures,
      options?.isCapabilityNamespace,
      options?.imports,
      options?.isNativeRouterQueryBinding,
      options?.isNativeRouterActionBinding,
      options?.isNativeRouterActionInvokerBinding,
      options?.isNativeRouterActionInvokerOwnerBinding,
      options?.observeParse,
      options?.projectImports,
    );

  // The partition is exhaustive by construction; assert it anyway. A tier that
  // is neither server nor client would silently drop a declaration out of BOTH
  // the publication surface and the client gate — the failure mode with no
  // symptom, which is the one this leg has paid for repeatedly.
  // Every callable and component must HAVE a source span. Without this the
  // mismatch surfaces later as an unlocated refusal or a verdict projection
  // fault instead of here, as a derivation fault naming the name.
  const { fnSpans, componentSpans } = declarationSpans(
    nf,
    options?.authoredOccurrences ?? [],
    [fnNodes, serverTierFnNodes, serverFunctionNodes],
    componentNodes,
  );
  for (const [names, spans, what] of [
    [fnNodes.keys(), fnSpans, "function"],
    [componentNodes.keys(), componentSpans, "component"],
  ] as const) {
    for (const name of names) {
      if (!spans.has(name)) {
        throw derivationInvariantBreak(
          `derive: top-level ${what} ${JSON.stringify(name)} has no authored source span`,
        );
      }
    }
  }
  const markedFunctionCount = [...serverTierFnNodes.values()].filter(
    (node) => node.kind === "FuncDecl",
  ).length;
  // fnNodes = server FuncDecls + client functions (FuncDecls and arrow consts).
  if (markedFunctionCount + clientHandlerNodes.size !== fnNodes.size) {
    throw derivationInvariantBreak(
      `derive: ${fnNodes.size} top-level functions partitioned into ` +
        `${markedFunctionCount} server + ${clientHandlerNodes.size} client`,
    );
  }

  return {
    source,
    nf,
    fnSpans,
    fnNodes,
    serverTierFnNodes,
    clientHandlerNodes,
    fnAuthoredNamesByRuntimeIdentity,
    bindings,
    entityNodes,
    serverFunctionNodes,
    queryNodes,
    classNodes,
    queryBodyNodes,
    componentNodes,
    componentSpans,
    liftedNodes,
    liftedByContentId,
    retainedCompiledExpressions,
    admittedClosures,
  };
}

// ---------------------------------------------------------------------------
// Rung 1.5 — lifted-node projection (KST_INLINE_HANDLER_INVALID / KST_INLINE_HANDLER_ID_MISMATCH)
// ---------------------------------------------------------------------------

/** Owner identity of a top-level declaration: `path#name`, exported or private. */
function moduleDeclarationId(path: string, name: string): string {
  return `${path}#${name}`;
}

function refuseLifted(detail: string, params: Record<string, string> = {}): never {
  throw new ViewStateError(liftedNodeAdmissionDiagnostic(detail, params));
}

/**
 * Structural JSX element paths, numbered as normalization's capture walk numbers them
 * (`normalize.ts` `walkElement`, `wire-admission.ts`), so `jsxHandlerSite` and element identities
 * agree across producers. Outside any element the path is the raw child-index path from `root`.
 * Each element or fragment numbers, in visit order, the elements and fragments it holds: those in
 * an attribute value other than an `on*` handler or a `ref` arrow, a spread operand, a direct
 * child, a template-slot arrow (one number for the arrow, whose element body takes it), and those
 * nested in any other child expression, each taking the next number where the walk meets it.
 * Elements below that walk's reach (inside an `on*` handler or a `ref` arrow) have no entry.
 */
function jsxElementPaths(root: NormNode): ReadonlyMap<NormNode, readonly number[]> {
  const paths = new Map<NormNode, readonly number[]>();
  /**
   * Find the elements in `node`. Outside an element (`next` undefined) `path` is the raw path of
   * `node`; inside one, `next` numbers each element met.
   */
  const descend = (
    node: NormNode,
    path: readonly number[],
    next?: () => readonly number[],
  ): void => {
    if (node.kind === "Element" || node.kind === "Fragment") {
      walkElement(node, next === undefined ? path : next());
      return;
    }
    forEachRuntimeChild(node, (child, index) => {
      descend(child, next === undefined ? [...path, index] : path, next);
    });
  };
  const walkElement = (element: NormNode, path: readonly number[]): void => {
    if (!paths.has(element)) paths.set(element, path);
    let next = 0;
    const nextPath = (): readonly number[] => [...path, next++];
    const embedded = (node: NormNode): void => descend(node, path, nextPath);
    const tag = Element.is(element) ? Element.tag(element) : "";
    if (Element.is(element)) {
      for (const attribute of Element.attrs(element)) {
        if (SpreadAttr.is(attribute)) {
          embedded(SpreadAttr.value(attribute));
          continue;
        }
        if (!Attr.is(attribute)) continue;
        const name = Attr.name(attribute);
        const value: NormNode | undefined = Attr.value(attribute);
        if (value === undefined || /^on[A-Z]/.test(name)) continue;
        if (name === "ref" && value.kind === "Arrow") continue;
        embedded(value);
      }
    }
    const content = Element.is(element)
      ? Element.content(element)
      : Fragment.is(element)
        ? Fragment.content(element)
        : [];
    const templateContent = platformSlotOf(tag, "children")?.kind === "template";
    for (const child of content) {
      if (child.kind === "Element" || child.kind === "Fragment") {
        walkElement(child, nextPath());
      } else if (Arrow.is(child) && templateContent) {
        const templatePath = nextPath();
        const body = Arrow.body(child);
        if (body.kind === "Element" || body.kind === "Fragment") walkElement(body, templatePath);
        else embedded(body);
      } else if (child.kind !== "JsxText") {
        embedded(child);
      }
    }
  };
  descend(root, []);
  return paths;
}

/** Snapshot-local internal element identity. DOM ids never participate. */
function elementIdentity(_element: NormNode, fallback: string): string {
  return fallback;
}

/**
 * Project every derived-inline `__h_` / `__m_` site in a module into the
 * hash-keyed {@link LiftedNode} table. Same scope + same hash = one entry
 * (memo dedup). Re-verifies provenance via handlerLiftName / memoLiftName;
 * free refs and PropRead roots must resolve in the lexical scope (KST_INLINE_HANDLER_INVALID);
 * provenance/hash mismatch refuses KST_INLINE_HANDLER_ID_MISMATCH system (a retired code's posture).
 */
async function projectLiftedNodes(
  module: {
    readonly nf: NormNode;
    readonly entityNodes: ReadonlyMap<string, NormNode>;
    readonly fnNodes: ReadonlyMap<string, NormNode>;
    /** The CLIENT partition — what the capture chokepoint gates. */
    readonly clientHandlerNodes: ReadonlyMap<string, NormNode>;
    readonly bindings: DerivedBinding[];
    readonly componentNodes: ReadonlyMap<
      string,
      { readonly nf: NormNode; readonly exported: boolean }
    >;
  },
  path: string,
  declIndex: DeclIndex,
  canonicalRetainedClosures:
    | ReadonlyMap<
        string,
        Extract<
          ClosureAnalysisResult,
          {
            readonly status: "admitted";
            readonly disposition: "retained-compiled";
          }
        >
      >
    | undefined,
  isCapabilityNamespace?: (name: string) => boolean,
  imports?: ReadonlyArray<ImportBinding & { readonly resolved?: boolean }>,
  isNativeRouterQueryBinding?: (target: DeclKey) => boolean,
  isNativeRouterActionBinding?: (target: DeclKey) => boolean,
  isNativeRouterActionInvokerBinding?: (target: BodyDeclTarget) => boolean,
  isNativeRouterActionInvokerOwnerBinding?: (target: BodyDeclTarget) => boolean,
  observeParse?: () => void,
  projectImports?: ReadonlyArray<{
    readonly path: string;
    readonly imports: ReadonlyArray<{
      readonly local: string;
      readonly imported: string;
      readonly specifier: string;
      readonly resolved?: boolean;
    }>;
  }>,
): Promise<{
  readonly liftedNodes: Map<string, LiftedNode>;
  readonly liftedByContentId: Map<NormNode, string>;
  readonly retainedCompiledExpressions: Set<NormNode>;
  readonly admittedClosures: Map<
    string,
    Extract<ClosureAnalysisResult, { readonly status: "admitted" }>
  >;
}> {
  const liftedNodes = new Map<string, LiftedNode>();
  /** Lift-site occurrence → path-qualified identity (object key). */
  const liftedByContentId = new Map<NormNode, string>();
  const retainedCompiledExpressions = new Set<NormNode>();
  const admittedClosures = new Map<
    string,
    Extract<ClosureAnalysisResult, { readonly status: "admitted" }>
  >();
  /**
   * The canonical row of one of this module's retained closures. A module holds only the rows it
   * owns: a callable the closure reaches in another module keeps its row there (its derivation or
   * the rebind writes it), so nothing here depends on another module's body.
   */
  const consumeCanonicalRetainedClosure = (
    key: string,
    detail: string,
  ): Extract<
    ClosureAnalysisResult,
    {
      readonly status: "admitted";
      readonly disposition: "retained-compiled";
    }
  > => {
    const root = canonicalRetainedClosures?.get(key);
    if (root === undefined) {
      refuseLifted(detail, { reason: "provenance-mismatch" });
    }
    // Rows this module owns that the closure reaches are among the canonical rows added below.
    if (root.occurrence.owner.modulePath === path) admittedClosures.set(key, root);
    return root;
  };
  const importFiles = projectImports ?? [{ path, imports: imports ?? [] }];
  const localSolidPrimitiveImportFacts = solidPrimitiveImportFacts(imports ?? []);
  const solidPrimitiveImportFactsByModule = (():
    | ReadonlyMap<string, NonNullable<ReturnType<typeof solidPrimitiveImportFacts>>>
    | undefined => {
    const rows = new Map<string, NonNullable<ReturnType<typeof solidPrimitiveImportFacts>>>();
    for (const file of importFiles) {
      const facts = solidPrimitiveImportFacts(file.imports);
      if (facts !== undefined) rows.set(file.path, facts);
    }
    if (localSolidPrimitiveImportFacts !== undefined && !rows.has(path)) {
      rows.set(path, localSolidPrimitiveImportFacts);
    }
    return rows.size === 0 ? undefined : rows;
  })();
  const importLocalPredicate = (
    bindings: ReadonlyArray<ImportBinding & { readonly resolved?: boolean }>,
  ): ((name: string) => boolean) => {
    const isForeignImportLocal = resolvedImportLocalPredicate(bindings);
    const capabilityLocals = new Set(
      bindings
        .filter((binding) => isReservedCapabilitySpecifier(binding.specifier))
        .map((binding) => binding.local),
    );
    return (name: string): boolean =>
      capabilityLocals.has(name) || isForeignImportLocal?.(name) === true;
  };
  const isResolvedImportLocalByModule = new Map<string, (name: string) => boolean>();
  for (const file of importFiles) {
    isResolvedImportLocalByModule.set(file.path, importLocalPredicate(file.imports));
  }
  if (!isResolvedImportLocalByModule.has(path)) {
    isResolvedImportLocalByModule.set(path, importLocalPredicate(imports ?? []));
  }
  const isResolvedImportLocal = isResolvedImportLocalByModule.get(path)!;
  const projectedLiftElements = new WeakSet<NormNode>();
  const closureProjectFacts = {
    ...(isCapabilityNamespace === undefined ? {} : { isCapabilityNamespace }),
    isProjectedAmbientName: (name: string) => NODE_ESM_INTRINSICS.has(name),
    isResolvedImportLocalByModule,
    ...(solidPrimitiveImportFactsByModule === undefined
      ? {}
      : { solidPrimitiveImportFactsByModule }),
    ...(isNativeRouterQueryBinding === undefined
      ? {}
      : { isNativeRouterQueryTarget: isNativeRouterQueryBinding }),
    ...(isNativeRouterActionBinding === undefined
      ? {}
      : { isNativeRouterActionTarget: isNativeRouterActionBinding }),
    ...(isNativeRouterActionInvokerBinding === undefined
      ? {}
      : { isNativeRouterActionInvokerTarget: isNativeRouterActionInvokerBinding }),
  };
  const closureEnvironment = (site: CaptureSite) =>
    closureAnalysisEnvironmentAt(declIndex, site.modulePath, site, closureProjectFacts);
  // Structural: an identity search over every child; the result is a raw child-index path. One
  // working path for the whole search, copied only when the target is found.
  const pathTo = (root: NormNode, target: NormNode): readonly number[] | undefined => {
    const path: number[] = [];
    const search = (node: NormNode): boolean => {
      if (node === target) return true;
      for (let index = 0; index < childCount(node); index += 1) {
        path.push(index);
        if (search(childAt(node, index))) return true;
        path.pop();
      }
      return false;
    };
    return search(root) ? path : undefined;
  };
  const locateClosure = (
    target: NormNode,
  ):
    | { readonly owner: DeclKey; readonly path: readonly number[]; readonly root: NormNode }
    | undefined => {
    const locals = declIndex.locals.get(path);
    if (locals === undefined) return undefined;
    for (const owner of locals.values()) {
      const record = declIndex.decls.get(owner);
      if (record === undefined) continue;
      if (declarationLocalNames(record.declaration)[0] !== owner.localName) continue;
      const occurrencePath = pathTo(record.declaration as NormNode, target);
      if (occurrencePath !== undefined) {
        return { owner, path: occurrencePath, root: record.declaration as NormNode };
      }
    }
    return undefined;
  };
  const canonicalTemplateSite = (arrow: NormNode): string => {
    const located = locateClosure(arrow);
    if (located === undefined) {
      refuseLifted("template closure occurrence has no canonical declaration owner", {
        reason: "provenance-mismatch",
      });
    }
    return canonicalClosureOccurrenceKey({
      owner: located.owner,
      occurrencePath: located.path,
      role: "callable",
    });
  };
  const placementAt = (
    root: NormNode,
    occurrencePath: readonly number[],
  ): ClosureExecutorPlacement => {
    let authority = ambientAuthorityPolicyForTop(root);
    let current = root;
    for (const index of occurrencePath) {
      current = childAt(current, index);
      if (InlineServerCallableDecl.is(current) || InlineServerFunction.is(current)) {
        authority = "server-module-permissive";
      } else if (authority === "compiled-client-open" && current.kind === "FuncDecl") {
        authority = ambientAuthorityPolicyForTop(current);
      }
    }
    return authority === "compiled-client-open" ? "retained-source" : "projected-runtime";
  };
  const validateClosure = (
    node: NormNode,
    site: CaptureSite,
    identity: string,
    recordAdmission = true,
  ): Extract<ClosureAnalysisResult, { readonly status: "admitted" }> => {
    const located = locateClosure(node);
    if (located === undefined) {
      refuseLifted("closure occurrence has no canonical declaration owner", {
        reason: "provenance-mismatch",
      });
    }
    const occurrence = {
      owner: located.owner,
      occurrencePath: located.path,
      // FunctionLike admits both InlineServerCallableDecl and InlineServerFunction.
      role: FunctionLike.is(node) ? ("callable" as const) : ("read" as const),
    };
    const placement = placementAt(located.root, located.path);
    const occurrenceKey = canonicalClosureOccurrenceKey(occurrence);
    if (
      recordAdmission &&
      placement === "retained-source" &&
      occurrence.role === "callable" &&
      canonicalRetainedClosures !== undefined
    ) {
      return consumeCanonicalRetainedClosure(
        occurrenceKey,
        `retained closure ${JSON.stringify(identity)} is absent from canonical derivation`,
      );
    }
    const result = analyzeClosure({
      occurrence,
      environment: closureEnvironment(site),
      placement,
    });
    if (result.status === "refused") {
      const name =
        result.diagnostic.code === "KST_INLINE_HANDLER_INVALID"
          ? result.diagnostic.name
          : undefined;
      refuseLifted(
        `closure analysis refused ${JSON.stringify(name ?? identity)} (${result.diagnostic.reason})`,
        {
          reason: result.diagnostic.reason,
          ...(name === undefined ? {} : { name }),
          identity,
        },
      );
    }
    if (!recordAdmission) return result;
    const pending = [result.occurrence, ...result.reachedCallables];
    const seen = new Set<string>();
    for (const occurrence of pending) {
      const key = canonicalClosureOccurrenceKey(occurrence);
      if (seen.has(key)) continue;
      seen.add(key);
      const admitted =
        key === canonicalClosureOccurrenceKey(result.occurrence)
          ? result
          : (() => {
              const record = declIndex.decls.get(occurrence.owner);
              if (record === undefined) {
                refuseLifted("reached callable owner is absent from the declaration index", {
                  reason: "provenance-mismatch",
                });
              }
              const analyzed = analyzeClosure({
                occurrence,
                environment: closureAnalysisEnvironmentAt(
                  declIndex,
                  occurrence.owner.modulePath,
                  {},
                  closureProjectFacts,
                ),
                placement: placementAt(record.declaration as NormNode, occurrence.occurrencePath),
              });
              if (analyzed.status === "refused") {
                refuseLifted("reached callable analysis disagrees with its reaching closure", {
                  reason: analyzed.diagnostic.reason,
                });
              }
              return analyzed;
            })();
      if (
        admitted.disposition === "retained-compiled" &&
        admitted.occurrence.role === "callable" &&
        canonicalRetainedClosures !== undefined
      ) {
        consumeCanonicalRetainedClosure(
          key,
          "reached retained callable is absent from canonical derivation",
        );
      } else if (admitted.occurrence.owner.modulePath === path) {
        // Another module's callable is analyzed here only to refuse; its row is that module's.
        admittedClosures.set(key, admitted);
      }
    }
    return result;
  };
  const admit = async (
    bareName: string,
    kind: "memo" | "handler",
    body: NormNode,
    scopeKey: string,
    definitionPrefix: string | null,
    site: CaptureSite,
  ): Promise<void> => {
    const closure = validateClosure(body, site, bareName);
    if (closure.disposition === "retained-compiled") {
      retainedCompiledExpressions.add(body);
      return;
    }
    const capturePlan = closure.plan;

    const identity =
      definitionPrefix !== null
        ? `${definitionPrefix}#${bareName}`
        : moduleDeclarationId(path, bareName);

    // Dedup: same scope + same hash = ONE node.
    if (!liftedNodes.has(identity)) {
      liftedNodes.set(identity, {
        kind,
        bareName,
        identity,
        scopeKey,
        nf: body,
        capturePlan,
        captureSite: site,
      });
    }
    // Site-keyed: identical content in different scopes keeps distinct identities;
    // same-scope sites with the same hash still share one identity value.
    liftedByContentId.set(body, identity);
  };

  /**
   * Try minting a memo lift. Lift roots that fail mint refuse KST_INLINE_HANDLER_ID_MISMATCH
   * fail-closed.
   *
   * The non-lift arms are NOT one class, so this does not open
   * with one bare return for all of them — the same reasoning `tryHandler`
   * below already states for the handler side:
   *
   * - a proven store `read-edge` (`busy()`) is not a lift, and minting nothing
   *   for it is not a loss because the projection lane resolves it: `unliftedPropValue`
   *   (`project-derive.ts`) switches on the SAME classification and answers
   *   `{$ref: shape.name}`. This is the one arm here whose justification was
   *   NOT true when it was written — at `3874bcb9` `propValueFromNode` had no
   *   arm for a bare getter and dropped it into `default: return {}`, which is
   *   the #567 defect itself. If that switch is reshaped, this `return null`
   *   becomes a silent drop again.
   * - an `inert` root is resolved WITHOUT reaching that switch, and always was:
   *   `propValueFromNode`'s own typed arms take `StrLit` / `NumLit` / `BoolLit`
   *   / `NullLit` / `Ident` / `PropRead` / `ArrayLit` / `ObjectLit` first, so a
   *   literal is its value and an `Ident` is `{$ref: name}` — never `{}`. Only
   *   the STRUCTURAL inert kinds reach `unliftedPropValue` (an `Element` in
   *   attribute position, `Missing`, an unprojected `Arrow`), and its `inert`
   *   arm answers `{}` there to keep the type rejection Tier-0 relies on.
   * - a `refuse` arm is a shape normalize itself refuses (KST_INVALID_JSX_ATTRIBUTE_OR_CHILD, a bare
   *   getter call whose `Ident` carries no name). Returning null there admits a
   *   value the source lane would have rejected and lands it in the checkpoint
   *   as nothing at all, so it raises the code the classifier carries — the
   *   same raise `unliftedPropValue` makes, so the two cannot disagree.
   *
   * The `default` arm makes the totality a COMPILER claim: a new classification
   * member stops the build here rather than silently taking `return null`. It
   * THROWS rather than returning the `never`: this function is value-returning
   * and both callers do `if (bare) await admit(bare, "memo", …)`, so a
   * returned classification object would be truthy and get admitted as a bare
   * name — fail-OPEN in exactly the regime (a dishonest `tsc`) the guard exists
   * for. KST_MODULE_DERIVATION_INVARIANT_BROKEN `system`: reaching it is a builder defect, never authored input.
   */
  const tryMemo = async (
    expr: NormNode,
    mintEnv: ReadonlyMap<string, string>,
    componentContext?: NormNode,
    computedBareCall = false,
  ): Promise<string | null> => {
    const classification = !computedBareCall ? {} : { bareCall: "lift-root" as const };
    const shape = classifyLiftRoot(expr, classification);
    switch (shape.kind) {
      case "read-edge":
      case "inert":
      case "constant":
        return null;
      case "refuse":
        throw new NormalizeError(
          shape.code,
          `read-position expression refused at derive: ${shape.reason}`,
          { id: shape.repair },
        );
      case "lift-root":
        break;
      default: {
        const exhaustive: never = shape;
        throw derivationInvariantBreak(
          `lift-root classification has an arm derive does not handle: ${JSON.stringify(exhaustive)}`,
        );
      }
    }
    try {
      try {
        return await memoLiftName(expr, mintEnv, componentContext, classification, observeParse);
      } catch {
        // Template-local PropRead roots need a module-seeded source image;
        // component props need the component-param source image. Both routes
        // still prove exact print/re-lower content identity.
        try {
          return await memoLiftName(expr, mintEnv, undefined, classification, observeParse);
        } catch (fallbackError) {
          if (mintEnv.size === 0) throw fallbackError;
          // The standalone source-image wrapper cannot spell a template
          // PropRead root. The complete module has already passed source
          // normalization; retain the canonical subtree/id recomputation here.
          return await memoLiftNameForAdmittedNf(expr, mintEnv, classification);
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      refuseLifted(`provenance mismatch on lifted memo: ${msg}`, {
        reason: "provenance-mismatch",
      });
    }
  };

  /**
   * Run the shared lift-root classifier before a retained-source early return,
   * so a value the classifier refuses refuses on the retained path too.
   * `tryMemo` repeats this total switch when projection is needed; this guard
   * is the retained arm. Returns true for a constant expression, which keeps
   * its authored site.
   */
  const enforceReadPositionClassification = (
    expr: NormNode,
    computedBareCall: boolean,
  ): boolean => {
    const shape = classifyLiftRoot(expr, computedBareCall ? { bareCall: "lift-root" } : {});
    switch (shape.kind) {
      case "read-edge":
      case "inert":
      case "lift-root":
        return false;
      case "constant":
        return true;
      case "refuse":
        throw new NormalizeError(
          shape.code,
          `read-position expression refused at derive: ${shape.reason}`,
          { id: shape.repair },
        );
      default: {
        const exhaustive: never = shape;
        throw derivationInvariantBreak(
          `lift-root classification has an arm derive does not handle: ${JSON.stringify(exhaustive)}`,
        );
      }
    }
  };

  /**
   * Try minting a handler lift. Non-lift shape refuses fail-closed; lift roots
   * that fail mint refuse provenance-mismatch (never silent-null).
   */
  const tryHandler = async (
    arrow: NormNode,
    mintEnv: ReadonlyMap<string, string>,
    componentContext?: NormNode,
    templateBinders: readonly string[] = [],
  ): Promise<string | null> => {
    if (!isHandlerLiftRoot(arrow)) {
      refuseLifted(`lifted handler admission refused: not a handler lift root`, {
        reason: "handler-shape",
      });
    }
    try {
      try {
        return await handlerLiftName(
          arrow,
          mintEnv,
          componentContext,
          templateBinders,
          observeParse,
        );
      } catch (error) {
        if (componentContext === undefined) throw error;
        return await handlerLiftName(arrow, mintEnv, undefined, templateBinders, observeParse);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      refuseLifted(`provenance mismatch on lifted handler: ${msg}`, {
        reason: "provenance-mismatch",
      });
    }
  };

  /** Bare event identifiers retain their authored lexical occurrence. */
  const checkBareIdentBindTarget = (
    target: NormNodeOf<"Ident">,
    viewIdentity: string,
    event: string,
    element: NormNodeOf<"Element">,
    site: CaptureSite,
  ): void => {
    const name = Ident.name(target);
    const resolution = resolveBinding({ ...site, declIndex }, name);
    if (
      resolution.status === "bound" &&
      "kind" in resolution.target &&
      resolution.target.kind === "body-decl" &&
      isNativeRouterActionInvokerOwnerBinding?.(resolution.target) === true
    ) {
      const decision = handlerBindTargetDecision(resolution, {
        isNativeRouterActionInvokerTarget: isNativeRouterActionInvokerBinding,
      });
      if (decision.status === "refused") {
        throw new ViewStateError(
          elementBindingRefusalDiagnostic(
            `${event}={${name}} names a mutable authenticated useAction invoker`,
            {
              view: viewIdentity,
              component: Element.tag(element),
              event,
              handler: name,
            },
          ),
        );
      }
    }
    const closure = validateClosure(target, site, `${viewIdentity}:${name}`);
    if (closure.disposition === "retained-compiled") {
      retainedCompiledExpressions.add(target);
      return;
    }
    if (resolution.status === "bound" && resolution.runtimeIdentity !== undefined) {
      module.bindings.push({ view: viewIdentity, event, routesTo: resolution.runtimeIdentity });
    }
  };

  const walkLiftSites = async (
    element: NormNode,
    scopeKey: string,
    definitionPrefix: string | null,
    mintEnv: ReadonlyMap<string, string>,
    site: CaptureSite,
    viewIdentity: string,
    jsxPath: readonly number[],
    jsxPaths: ReadonlyMap<NormNode, readonly number[]>,
    lexicallyBound: ReadonlySet<string> = new Set(),
    componentContext?: NormNode,
    retainCompiledExpressions = false,
  ): Promise<void> => {
    if (!Element.is(element) || projectedLiftElements.has(element)) return;
    projectedLiftElements.add(element);
    /** Enter a template Arrow body with the canonical resolver's binder site. */
    const enterTemplate = async (
      arrow: NormNode,
      templateJsxPath: readonly number[],
    ): Promise<void> => {
      // Templates are `__t_`, never lifted as `__h_` handlers.
      if (!Arrow.is(arrow)) return;
      const body = Arrow.body(arrow);
      const binderNames = [...paramListBindingNames(Arrow.params(arrow))];
      const nestedEnv = extendTemplateBinderEnv(mintEnv, Arrow.params(arrow));
      const nestedBound = new Set(lexicallyBound);
      for (const name of binderNames) nestedBound.add(name);
      const nestedSite = {
        ...site,
        templateBindings: Object.freeze([
          ...(site.templateBindings ?? []),
          { site: canonicalTemplateSite(arrow), names: Object.freeze(binderNames) },
        ]),
      };
      validateClosure(arrow, nestedSite, `${viewIdentity}:template:${arrow.id}`);
      const walkTemplateBody = async (
        node: NormNode,
        path: readonly number[],
        bound: ReadonlySet<string>,
      ): Promise<void> => {
        if (node.kind === "Element") {
          const elementPath = jsxPaths.get(node) ?? path;
          await walkLiftSites(
            node,
            scopeKey,
            definitionPrefix,
            nestedEnv,
            nestedSite,
            elementIdentity(
              node,
              elementPath.length === 0 ? scopeKey : `${scopeKey}@${elementPath.join(".")}`,
            ),
            elementPath,
            jsxPaths,
            bound,
            componentContext,
            retainCompiledExpressions,
          );
          return;
        }
        for (let index = 0; index < childCount(node); index += 1) {
          if (!isRuntimeChild(node, index)) continue;
          const opened = lexicalBindingsForChild(node, index);
          await walkTemplateBody(
            childAt(node, index),
            [...path, index],
            new Set([...bound, ...opened]),
          );
        }
      };
      await walkTemplateBody(body, templateJsxPath, nestedBound);
    };

    /**
     * The structural path of a nested element. One below normalization's reach (under an `on*`
     * handler) keeps its raw child-index path from this element.
     */
    const nestedPath = (node: NormNode, rawSteps: readonly number[]): readonly number[] =>
      jsxPaths.get(node) ?? [...jsxPath, ...rawSteps];
    const admitMemoValue = async (value: NormNode, attributeName: string): Promise<void> => {
      const hasReference = (node: NormNode): boolean =>
        node.kind === "Ident" || node.kind === "PropRead" || someRuntimeChild(node, hasReference);
      // CollectionDecl cannot reach here (top-level declaration only; this is a JSX value).
      const bareCall =
        Call.is(value) && Call.argCount(value) === 0 ? Call.callee(value) : undefined;
      const bareCallee =
        bareCall !== undefined && Ident.is(bareCall) ? Ident.name(bareCall) : undefined;
      const bareResolution =
        bareCallee === undefined
          ? undefined
          : resolveBinding(
              {
                ...site,
                declIndex,
                isResolvedImportLocal,
                isResolvedImportLocalByModule,
                ...(localSolidPrimitiveImportFacts === undefined
                  ? {}
                  : { solidPrimitiveImportFacts: localSolidPrimitiveImportFacts }),
                ...(solidPrimitiveImportFactsByModule === undefined
                  ? {}
                  : { solidPrimitiveImportFactsByModule }),
              },
              bareCallee,
            );
      const computedBareCall =
        platformAttrSlotOf(Element.tag(element), attributeName) === undefined &&
        bareCallee !== undefined &&
        !(
          !lexicallyBound.has(bareCallee) &&
          bareResolution?.status === "bound" &&
          bareResolution.capture.status === "allowed" &&
          bareResolution.capture.kind === "store"
        );
      const constant = enforceReadPositionClassification(value, computedBareCall);
      const closure =
        value.kind !== "StrLit" &&
        value.kind !== "NumLit" &&
        value.kind !== "BoolLit" &&
        value.kind !== "NullLit" &&
        value.kind !== "Missing" &&
        (value.kind === "Arrow" || value.kind === "FunctionExpr" || hasReference(value))
          ? validateClosure(value, site, `${viewIdentity}:${attributeName}`)
          : undefined;
      if (constant && (closure === undefined || closure.disposition === "retained-compiled")) {
        // A constant expression keeps its authored evaluation site, in a
        // component body or at module scope. This neither projects nor mints a
        // memo for it.
        retainedCompiledExpressions.add(value);
        return;
      }
      if (
        closure?.disposition === "retained-compiled" &&
        closure.deferredSemanticReferences.length === 0
      ) {
        retainedCompiledExpressions.add(value);
        return;
      }
      const bare = await tryMemo(value, mintEnv, componentContext, computedBareCall);
      if (bare) await admit(bare, "memo", value, scopeKey, definitionPrefix, site);
    };
    const containsJsxStructure = (node: NormNode): boolean =>
      node.kind === "Element" ||
      node.kind === "Fragment" ||
      someRuntimeChild(node, containsJsxStructure);
    const walkStructuredPropValue = async (
      node: NormNode,
      attributeName: string,
    ): Promise<void> => {
      if (node.kind === "Element" || node.kind === "Fragment") return;
      // Both Prop forms walk their one child: a method walks its FunctionExpr.
      if (MethodProp.is(node)) {
        await walkStructuredPropValue(MethodProp.method(node), attributeName);
        return;
      }
      if (Prop.is(node)) {
        await walkStructuredPropValue(Prop.value(node), attributeName);
        return;
      }
      if (node.kind === "ArrayLit") {
        for (const child of ArrayLit.elements(node)) {
          await walkStructuredPropValue(child, attributeName);
        }
        return;
      }
      if (node.kind === "ObjectLit") {
        for (const child of ObjectLit.properties(node)) {
          await walkStructuredPropValue(child, attributeName);
        }
        return;
      }
      await admitMemoValue(node, attributeName);
    };
    for (let attributeIndex = 0; attributeIndex < Element.attrCount(element); attributeIndex += 1) {
      const attribute = Element.attr(element, attributeIndex);
      if (SpreadAttr.is(attribute)) {
        const operand = SpreadAttr.value(attribute);
        const closure = validateClosure(operand, site, `${viewIdentity}:spread`);
        if (closure.disposition !== "retained-compiled") {
          throw new NormalizeError(
            "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
            "JSX spread attributes require compiled client execution",
          );
        }
        retainedCompiledExpressions.add(operand);
        continue;
      }
      if (Attr.is(attribute)) {
        const name = Attr.name(attribute);
        const value = Attr.value(attribute);
        if (!value) continue;
        if (!retainCompiledExpressions && /^on[A-Z]/.test(name) && value.kind === "Arrow") {
          const handlerSite = {
            ...site,
            handlerSite: jsxHandlerSite(element, name, jsxPath),
          };
          const closure = validateClosure(value, handlerSite, `${viewIdentity}:${name}`);
          if (closure.disposition === "retained-compiled") {
            retainedCompiledExpressions.add(value);
            continue;
          }
          const bare = await tryHandler(
            value,
            mintEnv,
            componentContext,
            site.templateBindings?.flatMap((binding) => binding.names) ?? [],
          );
          if (bare) {
            await admit(bare, "handler", value, scopeKey, definitionPrefix, handlerSite);
          }
          continue;
        }
        if (!retainCompiledExpressions && /^on[A-Z]/.test(name) && value.kind === "Ident") {
          checkBareIdentBindTarget(value, viewIdentity, name, element, {
            ...site,
            handlerSite: jsxHandlerSite(element, name, jsxPath),
          });
          continue;
        }
        if (!retainCompiledExpressions && /^on[A-Z]/.test(name)) {
          // Any other handler expression (a factory call, a member, a conditional) is
          // evaluated at the compiled element's prop construction site.
          validateClosure(
            value,
            { ...site, handlerSite: jsxHandlerSite(element, name, jsxPath) },
            `${viewIdentity}:${name}`,
          );
          retainedCompiledExpressions.add(value);
          continue;
        }
        if (!retainCompiledExpressions && !/^on[A-Z]/.test(name) && value.kind !== "Fragment") {
          if (
            (value.kind === "ArrayLit" || value.kind === "ObjectLit") &&
            containsJsxStructure(value)
          ) {
            await walkStructuredPropValue(value, name);
          } else {
            await admitMemoValue(value, name);
          }
        }
        // Nested structures under attr values (rare) — still walk.
        if (value.kind === "Element") {
          const structuralPath = nestedPath(value, [
            ...Element.attrPath(element, attributeIndex),
            Attr.slots.value,
          ]);
          await walkLiftSites(
            value,
            scopeKey,
            definitionPrefix,
            mintEnv,
            site,
            elementIdentity(value, `${scopeKey}@${structuralPath.join(".")}`),
            structuralPath,
            jsxPaths,
            lexicallyBound,
            componentContext,
            retainCompiledExpressions,
          );
        }
        continue;
      }
    }
    // The ref (RefWire) is a structural attachment wire, not a lift site.
    const content = Element.content(element);
    for (let contentIndex = 0; contentIndex < content.length; contentIndex += 1) {
      const child = content[contentIndex]!;
      const contentSlot = Element.contentChildSlot(element, contentIndex);
      if (child.kind === "Element") {
        const structuralPath = nestedPath(child, [contentSlot]);
        await walkLiftSites(
          child,
          scopeKey,
          definitionPrefix,
          mintEnv,
          site,
          elementIdentity(child, `${scopeKey}@${structuralPath.join(".")}`),
          structuralPath,
          jsxPaths,
          lexicallyBound,
          componentContext,
          retainCompiledExpressions,
        );
        continue;
      }
      if (child.kind === "JsxText") continue;
      if (child.kind === "Arrow") {
        // Inside a retained callback, only the authenticated For children slot
        // opens a template identity. Outside that exact boundary, preserve the
        // existing template projection for callback-shaped children.
        if (
          !retainCompiledExpressions ||
          platformSlotOf(Element.tag(element), "children")?.kind === "template"
        ) {
          await enterTemplate(child, [...jsxPath, contentSlot, Arrow.slots.body]);
        }
        continue;
      }
      // The expression itself still needs a read projection when its result
      // contains JSX. The complete-block walk projects its nested elements.
      if (child.kind === "Fragment") continue;
      // Expression child (lifted memo site).
      if (!retainCompiledExpressions) {
        await admitMemoValue(child, "children");
      }
    }
  };

  // The client handler rejoins the chokepoint it fell out of.
  //
  // Before the `action` keyword was deleted this was one loop, because a handler
  // was a `declNodes` kind. Converging it to `FuncDecl` moved it into `fnNodes`,
  // which nothing gated: the SAME unresolved free reference was refused
  // KST_INLINE_HANDLER_INVALID when spelled as a store-backed declaration and ACCEPTED with no
  // diagnostics when spelled `function`. A regression, reproduced against the pre-cutover
  // base, and fail-open — a missing chokepoint is fix-now at any trust class.
  //
  // Only the CLIENT partition is gated, and that is the whole reason had
  // to be decided before this could be fixed. Gating every top-level function
  // was measured and it refuses the reference product's own producers: capture
  // planning is built for the client tier, so `openTasks(ctx)` fails
  // `unresolved-ref` and `track()` fails `let`. Declared tier is what makes the
  // gate total on one side without being wrong on the other.
  //
  // The CALLABLE, never `children[0]`: a `FuncDecl` is [ParamList, TypeAnn,
  // Block], so `children[0]` is the parameter list and a plan walk rooted there
  // examines nothing and reports clean. That misread has now cost this leg ten
  // separate defects; `declCallableNode` owns the answer so an eleventh cannot
  // be spelled here.
  for (const [name, node] of module.clientHandlerNodes) {
    validateClosure(
      // An arrow `const`'s callable is its initializer.
      declaredFunction(node) ?? node,
      { modulePath: path },
      moduleDeclarationId(path, name),
      false,
    );
  }

  // Component-context lifts — identity under the definition/instance chain.
  for (const [defName, component] of module.componentNodes) {
    const definition = moduleDeclarationId(path, defName);
    const site: CaptureSite = {
      modulePath: path,
      component: { modulePath: path, localName: defName },
    };
    // Named body declarations share the same capture authority as lifts. This
    // check is admission-only: runtime materializes the identical plan recipe.
    if (!ComponentDecl.is(component.nf)) {
      throw derivationInvariantBreak(
        `derive: component ${JSON.stringify(defName)} is not a ComponentDecl`,
      );
    }
    const componentBody = ComponentDecl.body(component.nf);
    const componentJsxPaths = jsxElementPaths(componentBody);
    const walkComponentElements = async (
      node: NormNode,
      structuralPath: readonly number[],
      mintEnv: ReadonlyMap<string, string>,
      captureSite: CaptureSite,
      lexicallyBound: ReadonlySet<string>,
      retainCompiledExpressions = false,
      callableRole?: "template" | "retained-callback",
      platformAttrKind?: string,
    ): Promise<void> => {
      const startsRetainedCallback =
        callableRole === "retained-callback" && !retainCompiledExpressions;
      const retainsCompiledCallback =
        retainCompiledExpressions || callableRole === "retained-callback";
      if (startsRetainedCallback && node.kind !== "FuncDecl") {
        // This callable is the unit Solid invokes. Validate its complete
        // lexical/capture surface once; its nested reads and handlers remain
        // in compiled source rather than becoming detached lift identities.
        validateClosure(node, captureSite, `${definition}#retained-callback:${node.id}`);
      }
      if (node.kind === "Element") {
        // `structuralPath` is the raw child-index path; the element's own path is normalization's.
        const elementPath = componentJsxPaths.get(node) ?? structuralPath;
        await walkLiftSites(
          node,
          definition,
          definition,
          mintEnv,
          captureSite,
          elementIdentity(
            node,
            elementPath.length === 0 ? definition : `${definition}@${elementPath.join(".")}`,
          ),
          elementPath,
          componentJsxPaths,
          lexicallyBound,
          component.nf,
          retainsCompiledCallback,
        );
      }
      /** Walk one child; `steps` is its child-index path from `node`. */
      const visitChild = async (
        child: NormNode,
        steps: readonly number[],
        childCallableRole: "template" | "retained-callback" | undefined,
        childPlatformAttrKind: string | undefined,
      ): Promise<void> => {
        // Track ordinary lexical binders separately from real template sites.
        // Only a JSX-returning Arrow is materialized as a template at runtime.
        const opened =
          structuralPath.length === 0 && node === componentBody
            ? new Set<string>()
            : lexicalBindingsForChild(node, steps[0]!);
        const templateArrow =
          Arrow.is(node) &&
          steps[0] === Arrow.slots.body &&
          (child.kind === "Element" || child.kind === "Fragment") &&
          (callableRole === "template" ||
            (!retainCompiledExpressions && callableRole === undefined))
            ? node
            : undefined;
        const nestedEnv = new Map(mintEnv);
        for (const name of opened) nestedEnv.set(name, name);
        if (templateArrow !== undefined) {
          const callableEnv = extendTemplateBinderEnv(nestedEnv, Arrow.params(templateArrow));
          nestedEnv.clear();
          for (const [name, canonical] of callableEnv) nestedEnv.set(name, canonical);
        }
        const templateNames =
          templateArrow !== undefined
            ? [...paramListBindingNames(Arrow.params(templateArrow))]
            : [];
        const nestedSite =
          templateNames.length === 0
            ? captureSite
            : {
                ...captureSite,
                templateBindings: Object.freeze([
                  ...(captureSite.templateBindings ?? []),
                  {
                    site: canonicalTemplateSite(node),
                    names: Object.freeze(templateNames),
                  },
                ]),
              };
        await walkComponentElements(
          child,
          [...structuralPath, ...steps],
          nestedEnv,
          nestedSite,
          new Set([...lexicallyBound, ...opened]),
          retainsCompiledCallback,
          childCallableRole,
          childPlatformAttrKind,
        );
      };
      if (Element.is(node)) {
        // Attributes carry their platform slot kind; a content Arrow in a
        // template children slot is a template. The ref opens neither.
        const tag = Element.tag(node);
        for (let i = 0; i < Element.attrCount(node); i += 1) {
          const attribute = Element.attr(node, i);
          await visitChild(
            attribute,
            Element.attrPath(node, i),
            undefined,
            Attr.is(attribute) ? platformAttrSlotOf(tag, Attr.name(attribute))?.kind : undefined,
          );
        }
        const ref = Element.ref(node);
        const refSlot = Element.refSlot(node);
        if (ref !== undefined && refSlot !== undefined)
          await visitChild(ref, [refSlot], undefined, undefined);
        const content = Element.content(node);
        for (let i = 0; i < content.length; i += 1) {
          const child = content[i]!;
          await visitChild(
            child,
            [Element.contentChildSlot(node, i)],
            child.kind === "Arrow" && platformSlotOf(tag, "children")?.kind === "template"
              ? "template"
              : undefined,
            undefined,
          );
        }
        return;
      }
      for (let index = 0; index < childCount(node); index += 1) {
        if (!isRuntimeChild(node, index)) continue;
        const child = childAt(node, index);
        await visitChild(
          child,
          [index],
          node.kind === "Attr" &&
            (child.kind === "Arrow" || child.kind === "FunctionExpr") &&
            platformAttrKind === "errorFallback"
            ? "retained-callback"
            : undefined,
          undefined,
        );
      }
    };
    await walkComponentElements(componentBody, [], new Map(), site, new Set());
  }

  for (const [key, closure] of canonicalRetainedClosures ?? []) {
    if (closure.occurrence.owner.modulePath !== path) continue;
    admittedClosures.set(key, closure);
  }

  return {
    liftedNodes,
    liftedByContentId,
    retainedCompiledExpressions,
    admittedClosures,
  };
}

/**
 * Source → derived module. Throws @karst/graph NormalizeError (KST_PARSE_ERROR/KST_UNSUPPORTED_SOURCE_FORM).
 *
 * One-file project special case of {@link deriveProject} (path `app/main.tsx`):
 * same pipeline as multi-file.
 * Dynamic import avoids a static cycle with project-derive (which imports the
 * shared {@link deriveModuleFromNorm} helper).
 */
export async function derive(source: string): Promise<DerivedModule> {
  const { deriveProject } = await import("./project-derive");
  const project = await deriveProject([{ path: "app/main.tsx", source }]);
  const file = project.files[0];
  if (!file) throw new Error("derive: empty single-file project");
  return file.module;
}

/**
 * Occurrence-keyed set of projected `__h_` handler arrows for the effects
 * analyzer (`AnalyzeOptions.liftedHandlerNodes`, rung 1.5). Built from
 * the node→identity occurrence map (NOT the identity-deduped `liftedNodes`, which
 * collapses alpha-equivalent handlers) and keyed by the exact NF node so an
 * identical-body *unprojected* arrow is never admitted. Shared by EVERY
 * `analyzeModule` call site so admission and
 * publication agree — a projected inline handler must not pass admission then fail
 * KST_UNSUPPORTED_SOURCE_FORM at commit.
 */
export function liftedHandlerNodesOf(module: DerivedModule): Set<NormNode> {
  const nodes = new Set<NormNode>();
  for (const [node, identity] of module.liftedByContentId) {
    if (module.liftedNodes.get(identity)?.kind === "handler") {
      nodes.add(node);
    }
  }
  return nodes;
}
