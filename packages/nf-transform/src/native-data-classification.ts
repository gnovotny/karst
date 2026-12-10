/**
 * The native data classification pass (docs/specs/nf-ir.md#native-facts). Lowering writes every
 * `const q = query(...)`, `action(...)` and wrapped `withLiveRefresh(query(...))` /
 * `withOptimism(action(...), options)` declaration as an ordinary `VarDecl(Call)`; this pass
 * picks `CoreActionDecl` / `RouterClient*` / `RouterServer*` from the binding model:
 *
 * - the callee resolves to `solid-js` `action` or `@solidjs/router` `query` / `action`, directly
 *   or as the inner call of a `karst/reactive-data` wrapper;
 * - a Router declaration is server when its first argument is an inline server function, resolves
 *   to a server value (`"use server"` function, inline server callable or function, `server-export`
 *   const), or, for a query, resolves to `GET(<server value>)` from `@solidjs/web/server-functions`.
 *
 * Classification reads other modules' lowering-determined structure only, never their
 * classification, so it is a per-module function with no fixpoint.
 *
 * Modes:
 * - rewrite (`classifyProjectDataDeclarationsV1`): project normalization. Rewrites each
 *   declaration, refuses the misplaced and malformed ones, collects server-operation roots and
 *   refuses enclosing client captures of nested server functions (KST_SERVER_FUNCTION_INVALID).
 * - check (`classifyModuleDataDeclarationsV1`, `checkModuleDataClassificationV1`): admitted or
 *   filled NF. Computes what rewrite mode would write and reports or refuses kinds that differ.
 *
 * `dataClassificationSurfaceV1` is the per-module surface warm admissions compare to select the
 * importers to reclassify.
 *
 * Every walk is one `walkBindingsV1` pass per module; resolutions take the walk's scope chain and
 * one resolution cache per call (module bindings, proto scopes, `const` alias values), so the pass
 * is linear in module size plus the chains it follows, each followed once.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  childAt,
  childCount,
  declarationLocalNames,
  localShapeRefusal,
  moduleBindingsV1,
  moduleStatements,
  nodeAtPath,
  MAX_VALUE_RESOLUTION_DEPTH,
  resolutionCacheV1,
  resolveBindingV1,
  resolveValueV1,
  ValueResolutionDepthError,
  walkBindingsV1,
  type ActionDeclKind,
  type BindingV1,
  type DeclNode,
  type NormKind,
  type PackageImportOriginV1,
  type NormNode,
  type QueryDeclKind,
  type ResolutionCacheV1,
  type ResolutionProjectV1,
  type ResolvedValueV1,
  type ScopeChainV1,
} from "@karst/nf-core";
import {
  AsExpr,
  Call,
  ChainCall,
  ChainMember,
  Block,
  ComponentDecl,
  CoreActionDecl,
  FuncDecl,
  FunctionLike,
  Ident,
  ImportDecl,
  Index,
  InlineServerCallableDecl,
  InlineServerFunction,
  Member,
  Module,
  NonNull,
  ObjectLit,
  OptionalChain,
  Prop,
  RouterActionDeclaration,
  RouterDeclaration,
  RouterQueryDeclaration,
  StrLit,
  VarDecl,
} from "@karst/nf-core/nodes";

import { rekeyInlineServerFunctionRecordsV1, transferModuleSourceSidecars } from "./normalize";
import { NormalizeError, type ProtoNode } from "./proto";
import { failServerOperation } from "./server-operation-admission";
import {
  explicitGetCallV1,
  isServerFunctionNodeV1,
  isServerValueV1,
  SERVER_FUNCTIONS,
} from "./server-values";

export type DataDeclarationKindV1 = ActionDeclKind | QueryDeclKind;
export type ServerCandidateV1 =
  | "none"
  | "named-use-server"
  | "inline-use-server"
  | "explicit-get-use-server";

/** One data declaration as the pass writes it. */
export interface DataDeclarationV1 {
  readonly path: string;
  /** The declaration statement's occurrence (the `VarDecl` it replaces sits at the same path). */
  readonly occurrence: readonly number[];
  readonly name: string;
  readonly kind: DataDeclarationKindV1;
  readonly serverCandidate: ServerCandidateV1;
  /** Modules other than `path` its classification read: callee, wrapper, argument, `GET` chain (for invalidation). */
  readonly reads: readonly string[];
  /** `explicit-get-use-server`: the `GET(...)` call the first argument resolves to and its import. */
  readonly explicitGet?: ExplicitGetV1;
}

export interface ExplicitGetV1 {
  readonly path: string;
  readonly occurrence: readonly number[];
  readonly origin: PackageImportOriginV1;
}

/** A site whose node kind differs from what the pass writes (check mode). */
export interface DataDeclarationMismatchV1 {
  readonly occurrence: readonly number[];
  readonly name: string;
  /** What the pass writes there; `ordinary` keeps the `VarDecl`. */
  readonly expected: DataDeclarationKindV1 | "ordinary";
  readonly actual: NormKind;
}

export interface ModuleDataClassificationV1 {
  readonly declarations: readonly DataDeclarationV1[];
  readonly mismatches: readonly DataDeclarationMismatchV1[];
  /**
   * Modules other than this one any candidate's resolution read, including candidates that are not
   * declarations (a callee alias that could start resolving to `query`).
   */
  readonly reads: ReadonlySet<string>;
}

/** Named server functions a transport must be compiled for. */
export interface ServerOperationQueryRootsV1 {
  /** `${declaringPath}\0${localName}` of every action, query and direct-call root. */
  readonly named: ReadonlySet<string>;
}

export interface ProjectDataClassificationV1 {
  /** Every input module by path: the rewritten proto, or the input object when nothing changed. */
  readonly modules: ReadonlyMap<string, ProtoNode>;
  readonly declarations: readonly DataDeclarationV1[];
  readonly roots: ServerOperationQueryRootsV1;
  /** Modules holding a `RouterServerQueryDecl` after the rewrite. */
  readonly serverQueryModules: ReadonlySet<string>;
}

const SOLID = "solid-js";
const ROUTER = "@solidjs/router";
const REACTIVE_DATA = "karst/reactive-data";

type DataExport = "core-action" | "router-action" | "router-query";
type WrapperMode = "live-refresh" | "optimism";

const PLACEMENT_REFUSAL =
  "native Solid action/query declarations require one module- or component-scope const identifier";
const ANNOTATION_REFUSAL =
  "native Solid action/query declarations carry their contract in the exact initializer call, not a declaration annotation";
const PEELED_REFUSAL =
  "native Solid action/query declarations require the call itself as the initializer";
const OPTIONAL_REFUSAL =
  "native Solid data-operation declarations require a plain non-optional call";
const WRAPPER_REFUSAL =
  "native data wrapper requires exact withLiveRefresh or withOptimism provenance";
const CALLEE_REFUSAL =
  "native Solid action/query declarations require a callee without a type assertion";
const KIND_REFUSAL = "native data declaration kind differs from its classification";
const CAST_SOURCE_REFUSAL =
  "native Solid action/query declarations require their server source without a type assertion";
const CORE_INLINE_REFUSAL =
  'solid-js action takes no inline "use server" source; use the @solidjs/router action for a server source';
const GET_ACTION_REFUSAL =
  "@solidjs/router action takes no GET(...) source; GET marks a query source, so pass the server function to action directly";
const GET_DEFINITION_ACTION_REFUSAL =
  "an action takes no server function defined with GET(...), whose client stub sends a GET request; an action source is a server function without GET";
const NAMESPACE_ALIAS_REFUSAL =
  "native Solid action/query declarations require the callee through the package import itself, not a namespace alias";

// ---------------------------------------------------------------------------------------------
// Grammar of the declaration call.

function isQueryKind(kind: string): kind is QueryDeclKind {
  return kind === "RouterClientQueryDecl" || kind === "RouterServerQueryDecl";
}

const DATA_DECLARATION_KINDS: ReadonlySet<string> = new Set([
  "CoreActionDecl",
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
]);

/** Whether `node` is a classified data declaration statement (any of the five kinds). */
export function isDataDeclarationKind(kind: string): kind is DataDeclarationKindV1 {
  return DATA_DECLARATION_KINDS.has(kind);
}

const NON_STRING_VALUE_KINDS: ReadonlySet<string> = new Set([
  "ArrayLit",
  "Arrow",
  "BoolLit",
  "FunctionExpr",
  "Missing",
  "NullLit",
  "NumLit",
  "ObjectLit",
  "Spread",
]);

function isPotentialStringExpression(node: DeclNode | undefined): boolean {
  return node !== undefined && !NON_STRING_VALUE_KINDS.has(node.kind);
}

function routerActionOptionIsPinned(node: DeclNode | undefined): boolean {
  if (node === undefined) return false;
  if (!ObjectLit.is(node)) return isPotentialStringExpression(node);
  const count = ObjectLit.propertyCount(node);
  if (count === 0) return true;
  const property = ObjectLit.property(node, 0);
  // A method `name() {}` is not a pinned name: MethodProp fails `Prop.is`.
  return (
    count === 1 &&
    Prop.is(property) &&
    Prop.key(property) === "name" &&
    isPotentialStringExpression(Prop.value(property))
  );
}

/** Exact pinned declaration-call grammar; null when `call` satisfies it. */
function nativeDataCallGrammarRefusal(kind: DataDeclarationKindV1, call: DeclNode): string | null {
  if (!Call.is(call)) return "native data declaration must retain one exact Call";
  const args = Call.args(call);
  if (kind === "CoreActionDecl") {
    return args.length === 1 && args[0]?.kind !== "Spread"
      ? null
      : "solid-js action requires exactly one non-spread source argument";
  }
  if (isQueryKind(kind)) {
    if (args.length !== 2 || args[0]?.kind === "Spread")
      return "Router query requires exactly source and key arguments";
    return isPotentialStringExpression(args[1])
      ? null
      : "Router query key must retain the pinned non-spread string expression";
  }
  if (args.length < 1 || args.length > 2 || args[0]?.kind === "Spread") {
    return "Router action requires source and optional name-or-options only";
  }
  return args.length === 1 || routerActionOptionIsPinned(args[1])
    ? null
    : "Router action option must be a string expression or an object containing only optional name";
}

// ---------------------------------------------------------------------------------------------
// Resolution helpers.

function dataExportOf(value: ResolvedValueV1): DataExport | undefined {
  if (value.kind !== "package-export") return undefined;
  if (value.package === SOLID && value.export === "action") return "core-action";
  if (value.package === ROUTER && value.export === "action") return "router-action";
  if (value.package === ROUTER && value.export === "query") return "router-query";
  return undefined;
}

function wrapperModeOf(value: ResolvedValueV1): WrapperMode | undefined {
  if (value.kind !== "package-export" || value.package !== REACTIVE_DATA) return undefined;
  if (value.export === "withLiveRefresh") return "live-refresh";
  if (value.export === "withOptimism") return "optimism";
  return undefined;
}

/** The export a wrapper's inner call must resolve to. */
const WRAPPED_EXPORT: Readonly<Record<WrapperMode, DataExport>> = {
  "live-refresh": "router-query",
  optimism: "router-action",
};

/** A named server function a transport is compiled for: its declaring local name, else undefined. */
function namedServerRootName(value: ResolvedValueV1): string | undefined {
  if (value.kind !== "node") return undefined;
  const node = value.node;
  if (FuncDecl.is(node) && FuncDecl.serverTier(node)) return FuncDecl.name(node);
  if (VarDecl.is(node) && VarDecl.serverExport(node)) {
    const target = VarDecl.target(node);
    return Ident.is(target) ? Ident.name(target) : undefined;
  }
  return undefined;
}

/** Packages whose exports a data declaration callee or wrapper can name. */
const DATA_PACKAGES: ReadonlySet<string> = new Set([SOLID, ROUTER, REACTIVE_DATA]);

/**
 * Whether a callee rooted at `binding` can resolve to a data export: an import of a data package
 * or of a project module, or a `const` alias. Any other binding (a parameter, a local function,
 * another package) resolves to no data export and reads no other module, so it skips resolution.
 */
function mayNameDataValue(binding: BindingV1 | undefined): boolean {
  if (binding === undefined) return false;
  if (binding.kind === "const") return true;
  if (binding.kind !== "import") return false;
  const target = binding.import!.target;
  return (
    target.kind === "project" || (target.kind === "package" && DATA_PACKAGES.has(target.target))
  );
}

/** Whether a call of `binding` can reach a named server function (a local function, a project import, a `const`). */
function mayNameServerFunction(binding: BindingV1 | undefined): boolean {
  if (binding === undefined) return false;
  return (
    binding.kind === "function" ||
    binding.kind === "const" ||
    (binding.kind === "import" && binding.import!.target.kind === "project")
  );
}

const isFunctionOwner = (node: DeclNode): boolean =>
  FunctionLike.is(node) || ComponentDecl.is(node);

/** A `DeclNode` (proto or hashed NF) of kind `K`, as the generated accessors take it. */
type Of<K extends NormKind> = DeclNode & { readonly kind: K };

/** Peel `as` and `!` (both hold their operand in slot 0); `peeled` when any layer was removed. */
function peel(
  node: DeclNode,
  at: readonly number[],
): { readonly node: DeclNode; readonly at: readonly number[]; readonly peeled: boolean } {
  let current = node;
  let currentAt = at;
  while (AsExpr.is(current) || NonNull.is(current)) {
    current = AsExpr.is(current) ? AsExpr.operand(current) : NonNull.operand(current);
    currentAt = [...currentAt, AsExpr.slots.operand];
  }
  return { node: current, at: currentAt, peeled: current !== node };
}

/**
 * The callee spellings a data declaration can have: a name or a member of a name (`query`,
 * `R.query`). `R["query"]` and computed callees stay ordinary calls.
 */
const isCalleeShape = (node: DeclNode): boolean =>
  Ident.is(node) || (Member.is(node) && Ident.is(Member.object(node)));

function routerKind(
  exported: "router-action" | "router-query",
  server: boolean,
): DataDeclarationKindV1 {
  if (exported === "router-query")
    return server ? "RouterServerQueryDecl" : "RouterClientQueryDecl";
  return server ? "RouterServerActionDecl" : "RouterClientActionDecl";
}

type Placement = "module" | "component" | "other";

function placementOf(module: DeclNode, occurrence: readonly number[]): Placement {
  if (occurrence.length === 1) return "module";
  if (
    occurrence.length === 3 &&
    occurrence[1] === ComponentDecl.slots.body &&
    ComponentDecl.is(moduleStatements(module)[occurrence[0]!]!)
  ) {
    return "component";
  }
  return "other";
}

function serverDirectiveOf(module: DeclNode): boolean {
  return Module.is(module) && Module.serverDirective(module);
}

// ---------------------------------------------------------------------------------------------
// The module walk.

/** What the walk found at one candidate statement. */
interface DataSite {
  readonly occurrence: readonly number[];
  readonly statement: DeclNode;
  readonly name: string;
  readonly kind: DataDeclarationKindV1;
  readonly serverCandidate: ServerCandidateV1;
  readonly call: DeclNode;
  readonly wrapper?: {
    readonly mode: WrapperMode;
    readonly handle: string;
    readonly options: DeclNode | undefined;
  };
  /** The named server root (`${declaringPath}\0${localName}`) its first argument reaches. */
  readonly root?: string;
  readonly explicitGet?: ExplicitGetV1;
  readonly reads: ReadonlySet<string>;
}

interface WalkOptions {
  /** Collect named server roots (rewrite mode). */
  readonly roots?: Set<string>;
  /** Refuse enclosing client captures of nested server functions (KST_SERVER_FUNCTION_INVALID). */
  readonly captures: boolean;
  /** Classify data declarations; false walks for captures only. */
  readonly classify: boolean;
}

interface WalkResult {
  readonly sites: readonly DataSite[];
  readonly mismatches: readonly DataDeclarationMismatchV1[];
  readonly reads: ReadonlySet<string>;
}

/** An enclosing owner or nested server function on the walk's ancestor stack. */
interface StackEntry {
  readonly depth: number;
  readonly owner: boolean;
  readonly serverFunction: boolean;
  /** A server function with an owner above it: its client captures, by name. */
  readonly captures?: Set<string>;
}

function refuseCaptures(captures: ReadonlySet<string>, modulePath: string): void {
  if (captures.size === 0) return;
  const names = [...captures].sort(canonicalBytewiseCompare);
  const many = names.length !== 1;
  throw new NormalizeError(
    "KST_SERVER_FUNCTION_INVALID",
    `server function captures enclosing client binding${many ? "s" : ""} ${names.map((name) => JSON.stringify(name)).join(", ")}; pass ${many ? "them" : "it"} as an explicit argument`,
    {
      id: "fix-server-operation",
      params: { reason: "enclosing-capture", captures: names, modulePath },
    },
  );
}

class ModuleWalk {
  private readonly sites: DataSite[] = [];
  private readonly mismatches: DataDeclarationMismatchV1[] = [];
  private readonly reads = new Set<string>();
  private readonly stack: StackEntry[] = [];
  private readonly serverModule: boolean;

  constructor(
    private readonly path: string,
    private readonly module: DeclNode,
    private readonly project: ResolutionProjectV1,
    private readonly cache: ResolutionCacheV1,
    private readonly options: WalkOptions,
  ) {
    this.serverModule = serverDirectiveOf(module);
  }

  run(): WalkResult {
    let bindings = this.cache.bindings.get(this.module);
    if (bindings === undefined) {
      bindings = moduleBindingsV1(this.module);
      this.cache.bindings.set(this.module, bindings);
    }
    walkBindingsV1(
      this.module,
      (node, at, chain) => {
        this.popTo(at.length);
        if (this.options.captures) this.capture(node, chain);
        if (this.options.classify) {
          if (VarDecl.is(node)) this.variable(node, at, chain);
          else if (CoreActionDecl.is(node) || RouterDeclaration.is(node))
            this.declaration(node, at, chain);
          if (this.options.roots !== undefined && Call.is(node)) this.directCall(node, at, chain);
        }
        this.push(node, at.length);
      },
      bindings,
      this.cache.scopes,
    );
    this.popTo(0);
    return { sites: this.sites, mismatches: this.mismatches, reads: this.reads };
  }

  // -- ancestor stack ---------------------------------------------------------------------------

  private popTo(depth: number): void {
    while (this.stack.length > 0 && this.stack.at(-1)!.depth >= depth) {
      const entry = this.stack.pop()!;
      if (entry.captures !== undefined) refuseCaptures(entry.captures, this.path);
    }
  }

  private push(node: DeclNode, depth: number): void {
    const owner = isFunctionOwner(node);
    const serverFunction = isServerFunctionNodeV1(node);
    if (!owner && !serverFunction) return;
    const enclosed =
      this.options.captures && serverFunction && this.stack.some((entry) => entry.owner);
    this.stack.push({
      depth,
      owner,
      serverFunction,
      ...(enclosed ? { captures: new Set<string>() } : {}),
    });
  }

  /** The innermost server function with an owner above it, when the walk is inside one. */
  private captureRoot(): StackEntry | undefined {
    for (let index = this.stack.length - 1; index >= 0; index -= 1) {
      if (this.stack[index]!.captures !== undefined) return this.stack[index];
    }
    return undefined;
  }

  // -- KST_SERVER_FUNCTION_INVALID enclosing client captures --------------------------------------------------------

  /**
   * A value reference inside a nested server function S whose binding is declared outside S, in a
   * function or component owner (not module scope or a module-level block), cannot run on the
   * server: refuse it, wherever inside S it sits.
   */
  private capture(node: DeclNode, chain: ScopeChainV1): void {
    if (!Ident.is(node)) return;
    const root = this.captureRoot();
    if (root === undefined) return;
    const binding = chain.lookup(Ident.name(node));
    if (binding === undefined || binding.scope.length >= root.depth) return;
    // Bindings visible inside S but declared outside it sit at a scope above S; binders inside S
    // (S's own parameters and locals) open at S or below.
    if (!this.stack.some((entry) => entry.owner && entry.depth <= binding.scope.length)) return;
    root.captures!.add(binding.name);
  }

  // -- resolution -------------------------------------------------------------------------------

  /** A resolution whose alias chain exceeds the depth bound refuses KST_SOURCE_NESTING_DEPTH_EXCEEDED. */
  private bounded<T>(resolve: () => T): T {
    try {
      return resolve();
    } catch (error) {
      if (!(error instanceof ValueResolutionDepthError)) throw error;
      throw new NormalizeError(
        "KST_SOURCE_NESTING_DEPTH_EXCEEDED",
        `a const alias chain in ${error.path} exceeds the resolution depth bound (${MAX_VALUE_RESOLUTION_DEPTH}); name the value directly`,
        { id: "fix-parse-error", params: { modulePath: this.path } },
      );
    }
  }

  /** Resolve, recording the other modules read in `into` and in the module's reads. */
  private resolveInto(
    into: Set<string>,
    path: string,
    occurrence: readonly number[],
    chain?: ScopeChainV1,
  ): ResolvedValueV1 {
    const { value, reads } = this.bounded(() =>
      resolveValueV1(this.project, path, occurrence, {
        ...(chain === undefined ? {} : { chain }),
        cache: this.cache,
      }),
    );
    for (const read of path === this.path ? reads : [...reads, path]) {
      if (read === this.path) continue;
      this.reads.add(read);
      into.add(read);
    }
    return value;
  }

  // -- direct-call roots ------------------------------------------------------------------------

  /** A call of a named server function from client code (outside any server function or module). */
  private directCall(node: Of<"Call">, at: readonly number[], chain: ScopeChainV1): void {
    // The stack holds owners only (server functions are owners), so its top is the nearest one.
    if (this.serverModule || this.stack.at(-1)?.serverFunction === true) return;
    const callee = Call.callee(node);
    if (!Ident.is(callee) || !mayNameServerFunction(chain.lookup(Ident.name(callee)))) return;
    const value = this.resolveInto(new Set(), this.path, [...at, Call.slots.callee], chain);
    const name = namedServerRootName(value);
    if (name !== undefined && value.kind === "node")
      this.options.roots!.add(`${value.path}\0${name}`);
  }

  // -- candidates -------------------------------------------------------------------------------

  private refuse(detail: string, name: string): never {
    throw new NormalizeError("KST_UNSUPPORTED_SOURCE_FORM", detail, {
      id: "fix-parse-error",
      params: { declaration: name, modulePath: this.path },
    });
  }

  /** A `VarDecl` whose initializer may be a data declaration call. */
  private variable(node: Of<"VarDecl">, at: readonly number[], chain: ScopeChainV1): void {
    const init = VarDecl.init(node);
    if (init === undefined) return;
    const { node: current, at: currentAt, peeled } = peel(init, [...at, VarDecl.slots.init]);
    const reads = new Set<string>();
    const target = VarDecl.target(node);
    // A destructured target names its first bound name, so admission can locate the refusal.
    const name = Ident.is(target)
      ? Ident.name(target)
      : (declarationLocalNames(node)[0] ?? "<binding>");

    if (OptionalChain.is(current)) {
      const optional = this.optionalDataCall(current, currentAt, chain, reads);
      if (optional === undefined) return;
      this.serverModuleRefusal(at, optional, name);
      this.refuse(OPTIONAL_REFUSAL, name);
    }
    if (!Call.is(current)) return;
    if (VarDecl.serverExport(node)) this.serverExportGetRefusal(current, currentAt, chain, name);
    const head = this.callee(current, currentAt, chain, reads);
    if (head === undefined) return;
    const callee = head.value;
    let exported = dataExportOf(callee);
    let call: DeclNode = current;
    let callAt = currentAt;
    let wrapper: DataSite["wrapper"];
    let wrapperRefused = false;
    if (exported === undefined) {
      const mode = wrapperModeOf(callee);
      if (mode === undefined) return;
      const args = Call.args(current);
      if (mode === "live-refresh" ? args.length < 1 || args.length > 2 : args.length !== 2) return;
      const {
        node: inner,
        at: innerAt,
        peeled: innerPeeled,
      } = peel(args[0]!, [...currentAt, Call.argSlot(current, 0)]);
      if (!Call.is(inner)) return;
      const innerHead = this.callee(inner, innerAt, chain, reads);
      if (innerHead === undefined || dataExportOf(innerHead.value) !== WRAPPED_EXPORT[mode]) return;
      if (innerHead.peeled) this.refuse(CALLEE_REFUSAL, name);
      if (innerHead.namespaceAlias) this.refuse(NAMESPACE_ALIAS_REFUSAL, name);
      const wrapperHead = Call.callee(current);
      wrapperRefused =
        innerPeeled || !Ident.is(wrapperHead) || Call.typeArgList(current) !== undefined;
      exported = WRAPPED_EXPORT[mode];
      wrapper = {
        mode,
        handle: Ident.is(wrapperHead) ? Ident.name(wrapperHead) : "",
        options: args[1],
      };
      call = inner;
      callAt = innerAt;
    }

    this.serverModuleRefusal(at, exported, name);
    if (wrapperRefused) this.refuse(WRAPPER_REFUSAL, name);
    if (wrapper === undefined && head.peeled) this.refuse(CALLEE_REFUSAL, name);
    if (wrapper === undefined && head.namespaceAlias) this.refuse(NAMESPACE_ALIAS_REFUSAL, name);
    if (
      placementOf(this.module, at) === "other" ||
      VarDecl.declKind(node) !== "const" ||
      !Ident.is(target)
    ) {
      this.refuse(PLACEMENT_REFUSAL, name);
    }
    if (VarDecl.type(node) !== undefined) this.refuse(ANNOTATION_REFUSAL, name);
    if (peeled) this.refuse(PEELED_REFUSAL, name);
    this.site(node, at, chain, name, exported, call, callAt, wrapper, reads);
  }

  /** A call's callee value when its spelling can name a data export; `peeled` when cast. */
  private callee(
    call: Of<"Call">,
    at: readonly number[],
    chain: ScopeChainV1,
    reads: Set<string>,
  ):
    | {
        readonly value: ResolvedValueV1;
        readonly peeled: boolean;
        readonly namespaceAlias: boolean;
      }
    | undefined {
    const head = peel(Call.callee(call), [...at, Call.slots.callee]);
    if (!isCalleeShape(head.node)) return undefined;
    const root = Ident.is(head.node)
      ? head.node
      : (Member.object(head.node as Of<"Member">) as Of<"Ident">);
    const rootBinding = chain.lookup(Ident.name(root));
    if (!mayNameDataValue(rootBinding)) return undefined;
    // `NS.query` where `NS` is not the package namespace import itself (a const alias, a barrel).
    const objectBinding = Member.is(head.node) ? rootBinding : undefined;
    const namespaceAlias =
      Member.is(head.node) &&
      !(
        objectBinding?.kind === "import" &&
        objectBinding.import?.target.kind === "package" &&
        objectBinding.import.imported === "*"
      );
    return {
      value: this.resolveInto(reads, this.path, head.at, chain),
      peeled: head.peeled,
      namespaceAlias,
    };
  }

  /** The data export an optional chain calls (`query?.(...)`, `R?.query(...)`), if any. */
  private optionalDataCall(
    node: Of<"OptionalChain">,
    at: readonly number[],
    chain: ScopeChainV1,
    reads: Set<string>,
  ): DataExport | undefined {
    const segments = OptionalChain.segments(node);
    const callIndex = segments.findIndex((segment) => ChainCall.is(segment));
    if (callIndex < 0 || !Ident.is(OptionalChain.base(node))) return undefined;
    let value = this.resolveInto(reads, this.path, [...at, OptionalChain.slots.base], chain);
    for (const segment of segments.slice(0, callIndex)) {
      if (!ChainMember.is(segment) || value.kind !== "package-namespace") return undefined;
      value = {
        kind: "package-export",
        package: value.package,
        export: ChainMember.name(segment),
        origin: value.origin,
      };
    }
    return dataExportOf(value);
  }

  /** Data declarations in a module `"use server"` directive refuse KST_SERVER_FUNCTION_INVALID. */
  private serverModuleRefusal(at: readonly number[], exported: DataExport, name: string): void {
    if (!this.serverModule || at.length !== 1) return;
    failServerOperation(
      `a module "use server" directive cannot contain a native Solid ${exported === "router-query" ? "query" : "action"} declaration`,
      { declaration: name, modulePath: this.path },
    );
  }

  /**
   * A `"use server"` module export initialized by `GET(...)` refuses KST_SERVER_FUNCTION_INVALID: every export of such
   * a module is already a server function, and Solid's GET takes only a server function reference,
   * so the export cannot be built.
   */
  private serverExportGetRefusal(
    call: Of<"Call">,
    at: readonly number[],
    chain: ScopeChainV1,
    name: string,
  ): void {
    const head = peel(Call.callee(call), [...at, Call.slots.callee]);
    if (!isCalleeShape(head.node)) return;
    const root = Ident.is(head.node)
      ? head.node
      : (Member.object(head.node as Of<"Member">) as Of<"Ident">);
    const binding = chain.lookup(Ident.name(root));
    if (
      binding === undefined ||
      !(
        binding.kind === "const" ||
        (binding.kind === "import" &&
          (binding.import!.target.kind === "project" ||
            (binding.import!.target.kind === "package" &&
              binding.import!.target.target === SERVER_FUNCTIONS)))
      )
    )
      return;
    if (!this.isGetCall({ kind: "node", path: this.path, node: call, occurrence: at }, new Set()))
      return;
    failServerOperation(
      `GET(...) cannot wrap a "use server" module export: ${JSON.stringify(name)} is already a server function. Move it to a module without the "use server" directive as \`export const ${name} = GET(async () => { "use server"; ... })\``,
      { declaration: name, modulePath: this.path },
    );
  }

  /** An already classified declaration (check mode on admitted or filled NF). */
  private declaration(
    node: Of<DataDeclarationKindV1>,
    at: readonly number[],
    chain: ScopeChainV1,
  ): void {
    const router = RouterDeclaration.is(node) ? node : undefined;
    const name =
      router === undefined
        ? CoreActionDecl.name(node as Of<"CoreActionDecl">)
        : RouterDeclaration.name(router);
    const call: DeclNode =
      router === undefined
        ? CoreActionDecl.call(node as Of<"CoreActionDecl">)
        : RouterDeclaration.call(router);
    // Both layouts hold the call in slot 0.
    const callAt = [...at, CoreActionDecl.slots.call];
    const reads = new Set<string>();
    const ordinary = (): void => {
      this.mismatches.push(
        Object.freeze({
          occurrence: Object.freeze([...at]),
          name,
          expected: "ordinary",
          actual: node.kind,
        }),
      );
    };
    if (!Call.is(call)) return ordinary();
    const head = this.callee(call, callAt, chain, reads);
    const exported = head === undefined ? undefined : dataExportOf(head.value);
    if (exported === undefined || CoreActionDecl.is(node) !== (exported === "core-action"))
      return ordinary();
    if (head!.peeled) this.refuse(CALLEE_REFUSAL, name);
    if (head!.namespaceAlias) this.refuse(NAMESPACE_ALIAS_REFUSAL, name);
    let wrapper: DataSite["wrapper"];
    if (RouterDeclaration.is(node)) {
      const [mode, handle] = RouterQueryDeclaration.is(node)
        ? [
            RouterQueryDeclaration.liveRefreshMode(node),
            RouterQueryDeclaration.liveRefreshHandle(node),
          ]
        : RouterActionDeclaration.is(node)
          ? [
              RouterActionDeclaration.optimismMode(node),
              RouterActionDeclaration.optimismHandle(node),
            ]
          : [undefined, undefined];
      const options = RouterDeclaration.options(node);
      if (mode !== undefined && handle !== undefined) {
        const binding = chain.lookup(handle);
        if (binding === undefined) return ordinary();
        const resolved = this.bounded(() =>
          resolveBindingV1(this.project, this.path, binding, { cache: this.cache }),
        );
        for (const read of resolved.reads)
          if (read !== this.path) {
            this.reads.add(read);
            reads.add(read);
          }
        if (wrapperModeOf(resolved.value) !== mode || WRAPPED_EXPORT[mode] !== exported)
          return ordinary();
        if (mode === "optimism" && options === undefined) return ordinary();
        wrapper = { mode, handle, options };
      } else if (options !== undefined) {
        // Options without a wrapper have no source spelling.
        return ordinary();
      }
    }
    this.serverModuleRefusal(at, exported, name);
    if (placementOf(this.module, at) === "other") this.refuse(PLACEMENT_REFUSAL, name);
    this.site(node, at, chain, name, exported, call, callAt, wrapper, reads);
  }

  /** Classify one declaration, check its grammar and record it. */
  private site(
    statement: DeclNode,
    at: readonly number[],
    chain: ScopeChainV1,
    name: string,
    exported: DataExport,
    call: DeclNode,
    callAt: readonly number[],
    wrapper: DataSite["wrapper"],
    reads: Set<string>,
  ): void {
    const provisional: DataDeclarationKindV1 =
      exported === "core-action" ? "CoreActionDecl" : routerKind(exported, false);
    const grammar = nativeDataCallGrammarRefusal(provisional, call);
    if (grammar !== null) this.refuse(grammar, name);
    let serverCandidate: ServerCandidateV1 = "none";
    let root: DataSite["root"];
    let explicitGet: ExplicitGetV1 | undefined;
    const source = Call.is(call) ? Call.args(call)[0] : undefined;
    if (source !== undefined) {
      const sourceAt = [...callAt, Call.argSlot(call as Of<"Call">, 0)];
      if (exported === "core-action" && InlineServerFunction.is(source))
        this.refuse(CORE_INLINE_REFUSAL, name);
      if (InlineServerFunction.is(source)) {
        serverCandidate = "inline-use-server";
      } else {
        // The declaration call opens no scope, so the statement's chain is the argument's.
        const value = this.uncastSource(
          this.resolveInto(reads, this.path, sourceAt, chain),
          reads,
          name,
        );
        if (exported === "router-action" && this.isGetCall(value, reads))
          this.refuse(GET_ACTION_REFUSAL, name);
        if (
          exported !== "router-query" &&
          value.kind === "node" &&
          FuncDecl.is(value.node) &&
          FuncDecl.get(value.node) !== undefined
        )
          this.refuse(GET_DEFINITION_ACTION_REFUSAL, name);
        const get = exported === "router-query" ? this.explicitGet(value, reads, name) : undefined;
        const server = get?.server ?? value;
        if (get !== undefined) {
          serverCandidate = "explicit-get-use-server";
          explicitGet = get.call;
        } else if (exported !== "core-action" && isServerValueV1(value))
          serverCandidate = "named-use-server";
        const rootName = namedServerRootName(server);
        if (
          rootName !== undefined &&
          server.kind === "node" &&
          (exported === "core-action" || serverCandidate !== "none")
        ) {
          root = `${server.path}\0${rootName}`;
        }
      }
    }
    const kind =
      exported === "core-action"
        ? "CoreActionDecl"
        : routerKind(exported, serverCandidate !== "none");
    this.sites.push({
      occurrence: Object.freeze([...at]),
      statement,
      name,
      kind,
      serverCandidate,
      call,
      ...(wrapper === undefined ? {} : { wrapper }),
      ...(root === undefined ? {} : { root }),
      ...(explicitGet === undefined ? {} : { explicitGet }),
      reads,
    });
    if (statement.kind !== kind) {
      this.mismatches.push(
        Object.freeze({
          occurrence: Object.freeze([...at]),
          name,
          expected: kind,
          actual: statement.kind,
        }),
      );
    }
  }

  /**
   * A source value seen through `as` / `!` (resolution stops at a cast). A server function or a
   * `GET(...)` reached through a cast refuses: the cast would hide the server source and classify
   * the declaration client. A client value through a cast stays as it is.
   */
  private uncastSource(value: ResolvedValueV1, reads: Set<string>, name: string): ResolvedValueV1 {
    let current = value;
    let cast = false;
    while (current.kind === "node" && (AsExpr.is(current.node) || NonNull.is(current.node))) {
      cast = true;
      // `as` and `!` both hold their operand in slot 0.
      current = this.resolveInto(reads, current.path, [
        ...current.occurrence,
        AsExpr.slots.operand,
      ]);
    }
    if (cast && (isServerValueV1(current) || this.isGetCall(current, reads)))
      this.refuse(CAST_SOURCE_REFUSAL, name);
    return current;
  }

  /** Whether `value` is a one-argument call of `GET` from `@solidjs/web/server-functions`. */
  private isGetCall(value: ResolvedValueV1, reads: Set<string>): boolean {
    if (value.kind !== "node" || !Call.is(value.node)) return false;
    const callee = this.resolveInto(reads, value.path, [...value.occurrence, Call.slots.callee]);
    return (
      callee.kind === "package-export" &&
      callee.package === SERVER_FUNCTIONS &&
      callee.export === "GET"
    );
  }

  /** `GET(<server value>)` from `@solidjs/web/server-functions`: the call and the server value, else undefined. */
  private explicitGet(
    value: ResolvedValueV1,
    reads: Set<string>,
    name: string,
  ): { readonly call: ExplicitGetV1; readonly server: ResolvedValueV1 } | undefined {
    const get = explicitGetCallV1(value, (path, occurrence) =>
      this.resolveInto(reads, path, occurrence),
    );
    if (get === undefined) return undefined;
    const argument = this.uncastSource(
      this.resolveInto(reads, get.call.path, get.argument),
      reads,
      name,
    );
    return isServerValueV1(argument) ? { call: get.call, server: argument } : undefined;
  }
}

function walkModule(
  path: string,
  module: DeclNode,
  project: ResolutionProjectV1,
  cache: ResolutionCacheV1,
  options: WalkOptions,
): WalkResult {
  return new ModuleWalk(path, module, project, cache, options).run();
}

function declarationOf(path: string, site: DataSite): DataDeclarationV1 {
  return Object.freeze({
    path,
    occurrence: site.occurrence,
    name: site.name,
    kind: site.kind,
    serverCandidate: site.serverCandidate,
    reads: Object.freeze([...site.reads].sort(canonicalBytewiseCompare)),
    ...(site.explicitGet === undefined ? {} : { explicitGet: site.explicitGet }),
  });
}

function mismatchRefusal(path: string, mismatch: DataDeclarationMismatchV1): never {
  throw new NormalizeError(
    "KST_UNSUPPORTED_SOURCE_FORM",
    `${KIND_REFUSAL}: ${mismatch.name} is ${mismatch.actual}, classification writes ${mismatch.expected === "ordinary" ? "VarDecl" : mismatch.expected}`,
    { id: "fix-parse-error", params: { declaration: mismatch.name, modulePath: path } },
  );
}

// ---------------------------------------------------------------------------------------------
// Rewrite.

const MISSING: ProtoNode = Object.freeze({
  kind: "Missing",
  atoms: Object.freeze([]),
  children: Object.freeze([]),
});

/** The declaration node for a `VarDecl` site, reusing the call and argument objects (their sidecars stay valid). */
function declarationNode(site: DataSite): ProtoNode {
  const statement = site.statement as ProtoNode;
  const call = site.call as ProtoNode;
  const atoms =
    site.wrapper === undefined ? [site.name] : [site.name, site.wrapper.mode, site.wrapper.handle];
  const marker = VarDecl.is(statement) ? VarDecl.instance(statement) : undefined;
  if (site.kind === "CoreActionDecl" && marker !== undefined)
    throw new NormalizeError(
      "KST_TEMPLATE_INSTANCE_MARKER_INVALID",
      "CoreActionDecl cannot own a catalog marker",
    );
  const children =
    site.kind === "CoreActionDecl"
      ? [call]
      : [call, (site.wrapper?.options as ProtoNode | undefined) ?? MISSING, marker ?? MISSING];
  // The binder's name tokens spell the declaration's name atom.
  const target = VarDecl.is(statement) ? VarDecl.target(statement) : undefined;
  const nameSpans = target?.kind === "Ident" ? target.nameSpans : undefined;
  return {
    kind: site.kind,
    atoms,
    children,
    ...(statement.exported === true ? { exported: true as const } : {}),
    ...(statement.span === undefined ? {} : { span: statement.span }),
    ...(nameSpans === undefined ? {} : { nameSpans }),
  };
}

/**
 * The rewritten declaration must satisfy its kind's NF shape (wrapper options are the part the
 * source can get wrong: `withLiveRefresh` takes `{}` or `{ pollIntervalMs: <positive number> }`,
 * `withOptimism` an object literal). Refuse here, located at the declaration, not as a structural
 * fault when ids are assigned.
 */
function refuseDeclarationShape(path: string, site: DataSite, node: ProtoNode): void {
  const shape = localShapeRefusal(
    node as unknown as NormNode,
    site.occurrence.length === 1 ? "ordinary" : "component",
  );
  if (shape === null) return;
  const detail =
    site.wrapper?.mode === "live-refresh"
      ? "withLiveRefresh options must be {} or { pollIntervalMs: <positive number literal> }"
      : site.wrapper?.mode === "optimism"
        ? "withOptimism options must be an object literal"
        : `native data declaration does not satisfy its normal form (${shape})`;
  throw new NormalizeError("KST_UNSUPPORTED_SOURCE_FORM", detail, {
    id: "fix-parse-error",
    params: { declaration: site.name, modulePath: path },
  });
}

/** Replace the statements at `rewrites` (module statements and direct component-body statements). */
function rewriteModule(
  module: ProtoNode,
  rewrites: ReadonlyMap<string, { readonly at: readonly number[]; readonly node: ProtoNode }>,
): ProtoNode {
  const byStatement = new Map<
    number,
    { readonly at: readonly number[]; readonly node: ProtoNode }[]
  >();
  for (const rewrite of rewrites.values()) {
    const list = byStatement.get(rewrite.at[0]!) ?? [];
    list.push(rewrite);
    byStatement.set(rewrite.at[0]!, list);
  }
  const children = moduleStatements(module).map((statement, index): ProtoNode => {
    const list = byStatement.get(index);
    if (list === undefined) return statement;
    const direct = list.find((rewrite) => rewrite.at.length === 1);
    if (direct !== undefined) return direct.node;
    // Placement admits only direct component-body statements: [statement, body slot, index].
    if (!ComponentDecl.is(statement))
      throw new Error("data classification: rewrite below a non-component statement");
    const body = ComponentDecl.body(statement);
    const replaced = new Map(list.map((rewrite) => [rewrite.at[2]!, rewrite.node]));
    const block: ProtoNode = {
      ...body,
      children: Block.statements(body).map((child, at) => replaced.get(at) ?? child),
    };
    const slots = Array.from({ length: childCount(statement) }, (_, slot) =>
      slot === ComponentDecl.slots.body ? block : childAt(statement, slot),
    );
    return { ...statement, children: slots };
  });
  const next: ProtoNode = { ...module, children };
  transferModuleSourceSidecars(module, next);
  rekeyInlineServerFunctionRecordsV1(module, next);
  return next;
}

/**
 * Rewrite mode (project normalization). Classifies every module of `files`, rewrites each data
 * declaration, refuses the misplaced and malformed ones (KST_UNSUPPORTED_SOURCE_FORM, KST_SERVER_FUNCTION_INVALID in a `"use server"`
 * module) and enclosing client captures of nested server functions (KST_SERVER_FUNCTION_INVALID), and collects the
 * server-operation roots. `moduleAt` supplies modules outside `files` (deferred targets and their
 * support closure); `files` win over it.
 */
export function classifyProjectDataDeclarationsV1(
  files: readonly { readonly path: string; readonly module: ProtoNode }[],
  moduleAt: (path: string) => DeclNode | undefined,
): ProjectDataClassificationV1 {
  const byPath = new Map<string, DeclNode>(files.map((file) => [file.path, file.module]));
  const project: ResolutionProjectV1 = { moduleAt: (path) => byPath.get(path) ?? moduleAt(path) };
  const cache = resolutionCacheV1();
  const roots = new Set<string>();
  const modules = new Map<string, ProtoNode>();
  const declarations: DataDeclarationV1[] = [];
  const serverQueryModules = new Set<string>();
  for (const file of files) {
    const result = walkModule(file.path, file.module, project, cache, {
      roots,
      captures: true,
      classify: true,
    });
    const rewrites = new Map<
      string,
      { readonly at: readonly number[]; readonly node: ProtoNode }
    >();
    for (const site of result.sites) {
      declarations.push(declarationOf(file.path, site));
      if (site.kind === "RouterServerQueryDecl") serverQueryModules.add(file.path);
      if (site.root !== undefined) roots.add(site.root);
      if (VarDecl.is(site.statement)) {
        const node = declarationNode(site);
        refuseDeclarationShape(file.path, site, node);
        rewrites.set(site.occurrence.join(), { at: site.occurrence, node });
      }
    }
    // Rewrite input never holds a classified declaration whose kind differs; a fact-lowered one
    // that does refuses as check mode would.
    const stale = result.mismatches.find((mismatch) => isDataDeclarationKind(mismatch.actual));
    if (stale !== undefined) mismatchRefusal(file.path, stale);
    modules.set(
      file.path,
      rewrites.size === 0 ? file.module : rewriteModule(file.module, rewrites),
    );
  }
  return Object.freeze({
    modules,
    declarations: Object.freeze(declarations),
    roots: Object.freeze({ named: roots }),
    serverQueryModules,
  });
}

/**
 * Check mode: what the pass writes for module `path` and which sites differ, without rewriting.
 * Throws the same refusals as rewrite mode except enclosing captures. `module` wins over
 * `moduleAt(path)`.
 */
export function classifyModuleDataDeclarationsV1(
  path: string,
  module: DeclNode,
  moduleAt: (path: string) => DeclNode | undefined,
): ModuleDataClassificationV1 {
  const project: ResolutionProjectV1 = { moduleAt: (at) => (at === path ? module : moduleAt(at)) };
  const result = walkModule(path, module, project, resolutionCacheV1(), {
    captures: false,
    classify: true,
  });
  return Object.freeze({
    declarations: Object.freeze(result.sites.map((site) => declarationOf(path, site))),
    mismatches: Object.freeze(result.mismatches.slice()),
    reads: result.reads,
  });
}

/**
 * Edited NF (the NF operation executor): the module with each data declaration written as the
 * pass classifies it now, whatever kind an edit left it. A `VarDecl` becomes the kind rewrite mode
 * writes; a data declaration that classifies ordinary becomes the `VarDecl` lowering writes for its
 * source; a Router declaration whose class changed takes the new kind (the four Router kinds share
 * one layout). Throws the refusals of check mode except enclosing captures. Returns `module` itself
 * when nothing differs.
 */
export function reclassifyModuleDataDeclarationsV1(
  path: string,
  module: DeclNode,
  moduleAt: (path: string) => DeclNode | undefined,
): DeclNode {
  const project: ResolutionProjectV1 = { moduleAt: (at) => (at === path ? module : moduleAt(at)) };
  const result = walkModule(path, module, project, resolutionCacheV1(), {
    captures: false,
    classify: true,
  });
  if (result.mismatches.length === 0) return module;
  const rewrites = new Map<string, { readonly at: readonly number[]; readonly node: ProtoNode }>();
  for (const mismatch of result.mismatches) {
    const key = mismatch.occurrence.join();
    const statement = nodeAtPath(module, mismatch.occurrence)! as ProtoNode;
    let node: ProtoNode;
    if (mismatch.expected === "ordinary") node = ordinaryDeclarationNode(statement);
    else if (VarDecl.is(statement)) {
      const site = result.sites.find((candidate) => candidate.occurrence.join() === key)!;
      node = declarationNode(site);
      refuseDeclarationShape(path, site, node);
    } else node = { ...withoutId(statement), kind: mismatch.expected };
    rewrites.set(key, { at: mismatch.occurrence, node });
  }
  return rewriteModule(module as ProtoNode, rewrites);
}

/** `node` without a content id, which the edited node no longer has. */
function withoutId(node: ProtoNode): ProtoNode {
  const { id: _id, ...rest } = node as ProtoNode & { readonly id?: string };
  return rest;
}

/**
 * The `VarDecl` lowering writes for a data declaration's source: `const <name> = <call>`, or the
 * wrapper call around it (`withLiveRefresh(query(...))`, `withOptimism(action(...), options)`).
 */
function ordinaryDeclarationNode(statement: ProtoNode): ProtoNode {
  let name: string;
  let call: ProtoNode;
  let options = MISSING;
  let marker = MISSING;
  let handle: string | undefined;
  if (RouterDeclaration.is(statement)) {
    name = RouterDeclaration.name(statement);
    call = RouterDeclaration.call(statement);
    options = RouterDeclaration.options(statement) ?? MISSING;
    marker = RouterDeclaration.instance(statement) ?? MISSING;
    handle = RouterActionDeclaration.is(statement)
      ? RouterActionDeclaration.optimismHandle(statement)
      : RouterQueryDeclaration.is(statement)
        ? RouterQueryDeclaration.liveRefreshHandle(statement)
        : undefined;
  } else if (CoreActionDecl.is(statement)) {
    name = CoreActionDecl.name(statement);
    call = CoreActionDecl.call(statement);
  } else {
    throw new Error(`data classification: ${statement.kind} is not a data declaration`);
  }
  const init: ProtoNode =
    handle === undefined
      ? call
      : {
          kind: "Call",
          atoms: [],
          children: [
            { kind: "Ident", atoms: [handle], children: [] },
            MISSING,
            call,
            ...(options.kind === "Missing" ? [] : [options]),
          ],
        };
  return {
    kind: "VarDecl",
    atoms: ["const"],
    children: [{ kind: "Ident", atoms: [name], children: [] }, MISSING, init, marker],
    ...(statement.exported === true ? { exported: true as const } : {}),
  };
}

/**
 * Check mode for admitted or filled NF (`validateNormalizedProjectV1`): refuses a data
 * declaration kind that differs from its classification (KST_UNSUPPORTED_SOURCE_FORM) and enclosing client captures
 * (KST_SERVER_FUNCTION_INVALID), in one walk.
 */
export function checkModuleDataClassificationV1(
  path: string,
  module: DeclNode,
  moduleAt: (path: string) => DeclNode | undefined,
): void {
  const project: ResolutionProjectV1 = { moduleAt: (at) => (at === path ? module : moduleAt(at)) };
  const result = walkModule(path, module, project, resolutionCacheV1(), {
    captures: true,
    classify: true,
  });
  if (result.mismatches.length > 0) mismatchRefusal(path, result.mismatches[0]!);
}

/**
 * KST_SERVER_FUNCTION_INVALID: a server function nested in a function or component (an inline server function in a
 * component body, say) that references a binding of an enclosing function or component. The
 * function runs on the server, where the client binding does not exist; pass it as an argument.
 */
export function refuseEnclosingClientCapturesV1(path: string, module: DeclNode): void {
  const project: ResolutionProjectV1 = { moduleAt: (at) => (at === path ? module : undefined) };
  walkModule(path, module, project, resolutionCacheV1(), { captures: true, classify: false });
}

// ---------------------------------------------------------------------------------------------
// Invalidation surface: what an importer's classification can read through each export of a module.

/**
 * What an importer's NF reads of an imported declaration's kind: a query, a Router action and a
 * `solid-js` action lower their uses differently (capture planning, wire admission), and
 * server versus client does not change the class.
 */
export type DataKindClassV1 = "query" | "router-action" | "core-action" | "ordinary";

export interface DataClassificationSurfaceV1 {
  /** Exported value name → canonical trace of everything classification can read through it. */
  readonly traces: ReadonlyMap<string, string>;
  /** Exported declaration name → its declaration kind class (re-exports carry none). */
  readonly kindClasses: ReadonlyMap<string, DataKindClassV1>;
  /** `${target}\0${imported}` of each import or re-export binding → exported names whose trace reaches it. */
  readonly exportsByImport: ReadonlyMap<string, readonly string[]>;
}

export interface DataClassificationSurfaceDeltaV1 {
  /** Exported names whose trace differs, added and removed names included. */
  readonly traces: ReadonlySet<string>;
  /** Exported declaration names whose kind class differs, added and removed names included. */
  readonly kindClasses: ReadonlySet<string>;
}

const surfaces = new WeakMap<DeclNode, DataClassificationSurfaceV1>();

function kindClassOf(kind: string): DataKindClassV1 {
  if (isQueryKind(kind)) return "query";
  if (kind === "CoreActionDecl") return "core-action";
  return isDataDeclarationKind(kind) ? "router-action" : "ordinary";
}

/**
 * The module's classification surface: each export's trace is `resolveValueV1` run inside the
 * module only, imports kept as leaves, serialized (`server`, `pkg(p,e)`, `pkgns(p)`,
 * `import(kind,target,imported)`, `reexport(target,name)`, `call(callee,argc,arg0)`, `opaque`,
 * `other`, ...). Linear in module size; cached per module object (accepted NF is immutable).
 */
export function dataClassificationSurfaceV1(
  module: NormNode | DeclNode,
): DataClassificationSurfaceV1 {
  const cached = surfaces.get(module);
  if (cached !== undefined) return cached;
  const bindings = moduleBindingsV1(module);
  const traces = new Map<string, string>();
  const kindClasses = new Map<string, DataKindClassV1>();
  const exportsByImport = new Map<string, string[]>();
  const note = (keys: ReadonlySet<string>, name: string): void => {
    for (const key of keys) {
      const names = exportsByImport.get(key);
      if (names === undefined) exportsByImport.set(key, [name]);
      else if (!names.includes(name)) names.push(name);
    }
  };

  const traceBinding = (
    binding: BindingV1,
    touched: Set<string>,
    visiting: Set<number>,
  ): string => {
    switch (binding.kind) {
      case "import": {
        const { target, imported } = binding.import!;
        if (target.kind === "package")
          return imported === "*" ? `pkgns(${target.target})` : `pkg(${target.target},${imported})`;
        touched.add(`${target.target}\0${imported}`);
        return `import(${target.kind},${target.target},${imported})`;
      }
      case "function": {
        const node = nodeAtPath(module, binding.binder.slice(0, 1))!;
        return (FuncDecl.is(node) && FuncDecl.serverTier(node)) || InlineServerCallableDecl.is(node)
          ? "server"
          : "other";
      }
      case "const":
      case "let":
      case "var": {
        const index = binding.binder[0]!;
        const declaration = nodeAtPath(module, [index]);
        if (
          declaration === undefined ||
          !VarDecl.is(declaration) ||
          binding.binder.length !== 2 ||
          binding.binder[1] !== VarDecl.slots.target
        ) {
          return "opaque";
        }
        if (VarDecl.serverExport(declaration)) return "server";
        const init = VarDecl.init(declaration);
        if (binding.kind !== "const" || init === undefined) return "opaque";
        if (visiting.has(index)) return "cycle";
        visiting.add(index);
        try {
          return trace(init, touched, visiting);
        } finally {
          visiting.delete(index);
        }
      }
      default:
        return "opaque";
    }
  };

  // Module-level initializers only: nothing below a function is traced, so module scope binds every name.
  const trace = (node: DeclNode, touched: Set<string>, visiting: Set<number>): string => {
    if (Ident.is(node)) {
      const binding = bindings.get(Ident.name(node));
      return binding === undefined ? "free" : traceBinding(binding, touched, visiting);
    }
    if (Member.is(node))
      return member(trace(Member.object(node), touched, visiting), Member.name(node));
    if (Index.is(node)) {
      const object = trace(Index.object(node), touched, visiting);
      const key = Index.index(node);
      if (StrLit.is(key)) return member(object, StrLit.value(key));
      return object.startsWith("pkgns(") ? `pkgdyn(${object.slice(6, -1)})` : "other";
    }
    if (InlineServerFunction.is(node)) return "server";
    if (Call.is(node)) {
      const count = Call.argCount(node);
      const first = count === 0 ? "-" : Call.arg(node, 0);
      const arg0 =
        typeof first === "string"
          ? first
          : first.kind === "Spread"
            ? "spread"
            : trace(first, touched, visiting);
      return `call(${trace(Call.callee(node), touched, visiting)},${count},${arg0})`;
    }
    return "other";
  };
  const member = (object: string, name: string): string =>
    object.startsWith("pkgns(")
      ? `pkg(${object.slice(6, -1)},${name})`
      : `member(${object},${name})`;

  for (const statement of moduleStatements(module)) {
    if (statement.exported !== true) continue;
    if (ImportDecl.is(statement)) {
      // A re-export (`export { x } from "./m"`): renamed and package re-exports are refused upstream.
      if (ImportDecl.typeOnly(statement)) continue;
      const target = ImportDecl.target(statement);
      for (let binding = 0; binding < ImportDecl.bindingCount(statement); binding += 1) {
        if (ImportDecl.bindingMode(statement, binding) !== "value") continue;
        const name = ImportDecl.bindingImported(statement, binding);
        traces.set(name, `reexport(${ImportDecl.targetKind(statement)},${target},${name})`);
        note(new Set([`${target}\0${name}`]), name);
      }
      continue;
    }
    const names = declarationLocalNames(statement);
    if (names.length === 0) continue;
    const kindClass = kindClassOf(statement.kind);
    for (const name of names) kindClasses.set(name, kindClass);
    if (VarDecl.is(statement) && Ident.is(VarDecl.target(statement))) {
      const touched = new Set<string>();
      const binding = bindings.get(names[0]!);
      const value = binding === undefined ? "opaque" : traceBinding(binding, touched, new Set());
      traces.set(names[0]!, value);
      note(touched, names[0]!);
      continue;
    }
    const value = VarDecl.is(statement)
      ? "opaque"
      : (FuncDecl.is(statement) && FuncDecl.serverTier(statement)) ||
          InlineServerCallableDecl.is(statement)
        ? "server"
        : "other";
    for (const name of names) traces.set(name, value);
  }

  const surface: DataClassificationSurfaceV1 = Object.freeze({
    traces,
    kindClasses,
    exportsByImport: new Map(
      [...exportsByImport].map(([key, names]) => [key, Object.freeze(names)]),
    ),
  });
  surfaces.set(module, surface);
  return surface;
}

function changedKeys<V>(
  before: ReadonlyMap<string, V> | undefined,
  after: ReadonlyMap<string, V> | undefined,
  absent?: V,
): Set<string> {
  const changed = new Set<string>();
  for (const [name, value] of before ?? [])
    if ((after?.get(name) ?? absent) !== value) changed.add(name);
  for (const [name, value] of after ?? [])
    if ((before?.get(name) ?? absent) !== value) changed.add(name);
  return changed;
}

/**
 * Exported names whose trace or kind class differs between two surfaces (an absent module has
 * none). An importer sees a name the module does not declare as ordinary, so a name that appears
 * or disappears as an ordinary declaration changes no kind class.
 */
export function dataClassificationSurfaceDeltaV1(
  before: DataClassificationSurfaceV1 | undefined,
  after: DataClassificationSurfaceV1 | undefined,
): DataClassificationSurfaceDeltaV1 {
  return Object.freeze({
    traces: changedKeys(before?.traces, after?.traces),
    kindClasses: changedKeys(before?.kindClasses, after?.kindClasses, "ordinary"),
  });
}

// ---------------------------------------------------------------------------------------------
// Reclassification selection: the unchanged modules a change's surface delta reaches.
//
// A data declaration's kind reads other modules' lowering-determined structure (its source, callee
// alias, wrapper, `GET(...)` chain), and an importer's NF reads an imported declaration's kind
// class. Besides the changed modules, a change therefore reaches every unchanged module whose
// classification differs once a changed module's surface changed (`reclassified`), found by
// walking importers along the exports whose trace reaches the change, and every unchanged module
// that references an import whose kind class changed (`kindDependents`), through re-export hops
// (barrels) as `isNativeRouterQueryTarget` follows them. Warm admission
// (`@karst/authoring` `semantic-invalidation-basis.ts`) re-derives both; the NF operation executor
// (`apply.ts` `reclassifyDataDeclarations`) rewrites a `reclassified` module. Nothing is stored:
// surfaces are cached per module object and the caller supplies the importers. A change whose
// changed modules keep their surfaces (a body or JSX edit, an unrelated module) checks nothing.

/** One import or re-export binding of a module (`local` is null for a re-export). */
export interface ReclassificationImporterV1 {
  readonly sourcePath: string;
  readonly imported: string | null;
  readonly local: string | null;
}

export interface ReclassificationSelectionV1 {
  /** Unchanged modules whose data declaration kinds differ from their accepted NF. */
  readonly reclassified: ReadonlySet<string>;
  /**
   * Stale modules (`stale`) a classification read: the selection is valid only once they are
   * current, so the caller re-derives them and selects again.
   */
  readonly staleReads: ReadonlySet<string>;
  /** Unchanged modules that reference an import whose declaration kind class changed. */
  readonly kindDependents: ReadonlySet<string>;
}

const NO_SELECTION: ReclassificationSelectionV1 = Object.freeze({
  reclassified: new Set<string>(),
  staleReads: new Set<string>(),
  kindDependents: new Set<string>(),
});

/** Whether `module` reads the module-scope import binding `local` anywhere. */
function referencesImport(module: DeclNode, local: string): boolean {
  let found = false;
  walkBindingsV1(module, (node, _at, chain) => {
    if (!Ident.is(node) || Ident.name(node) !== local) return false;
    const binding = chain.lookup(local);
    found = binding?.kind === "import" && binding.scope.length === 0;
    return found;
  });
  return found;
}

/**
 * The `exportsByImport` key of `module`'s binding of `imported`: its import local `local`, or its
 * re-export of `imported` when `local` is null. Read from the importer's own NF, since its target
 * need not be the changed module (unresolved before, or retargeted by this change).
 */
function importBindingKey(
  module: DeclNode,
  imported: string,
  local: string | null,
): string | undefined {
  if (local !== null) {
    const binding = moduleBindingsV1(module).get(local);
    return binding?.import === undefined
      ? undefined
      : `${binding.import.target.target}\0${binding.import.imported}`;
  }
  for (const statement of moduleStatements(module)) {
    if (statement.exported !== true || !ImportDecl.is(statement)) continue;
    for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
      if (ImportDecl.bindingImported(statement, at) === imported)
        return `${ImportDecl.target(statement)}\0${imported}`;
    }
  }
  return undefined;
}

/**
 * Select the unchanged modules a change reaches for classification. `moduleAt` returns a module's
 * successor NF when the change re-derived it, else its accepted NF; `stale` names modules whose
 * `moduleAt` NF the change alters but has not re-derived yet (an importer of a module that
 * appeared or disappeared); `observeCheck` counts each check-mode classification.
 */
export function selectReclassificationV1(input: {
  readonly changed: readonly {
    readonly path: string;
    readonly before?: DeclNode;
    readonly after?: DeclNode;
  }[];
  readonly importersOf: (path: string) => readonly ReclassificationImporterV1[];
  readonly moduleAt: (path: string) => DeclNode | undefined;
  readonly stale?: (path: string) => boolean;
  readonly observeCheck: () => void;
}): ReclassificationSelectionV1 {
  type Item = { readonly module: string; readonly name: string; readonly why: "trace" | "kind" };
  const pending: Item[] = [];
  const queued = new Set<string>();
  const push = (module: string, name: string, why: Item["why"]): void => {
    const key = `${module}\0${name}\0${why}`;
    if (queued.has(key)) return;
    queued.add(key);
    pending.push({ module, name, why });
  };
  const surface = (module: DeclNode | undefined): DataClassificationSurfaceV1 | undefined =>
    module === undefined ? undefined : dataClassificationSurfaceV1(module);
  const changed = new Set(input.changed.map((row) => row.path));
  for (const row of input.changed) {
    const before = surface(row.before);
    const after = surface(row.after);
    const delta = dataClassificationSurfaceDeltaV1(before, after);
    for (const name of delta.traces) {
      push(row.path, name, "trace");
      // A re-export carries no kind class of its own; one that appears, disappears or retargets
      // changes the kind its importers see.
      if (
        before?.traces.get(name)?.startsWith("reexport(") === true ||
        after?.traces.get(name)?.startsWith("reexport(") === true
      )
        push(row.path, name, "kind");
    }
    for (const name of delta.kindClasses) push(row.path, name, "kind");
  }
  if (pending.length === 0) return NO_SELECTION;

  const reclassified = new Set<string>();
  const staleReads = new Set<string>();
  const kindDependents = new Set<string>();
  const checked = new Set<string>();
  const check = (path: string): void => {
    if (checked.has(path) || changed.has(path)) return;
    checked.add(path);
    const module = input.moduleAt(path);
    if (module === undefined) return;
    input.observeCheck();
    let classification;
    try {
      classification = classifyModuleDataDeclarationsV1(path, module, input.moduleAt);
    } catch (error) {
      // Re-derivation reports the refusal with its location.
      if (!(error instanceof NormalizeError)) throw error;
      reclassified.add(path);
      return;
    }
    for (const read of classification.reads) if (input.stale?.(read) === true) staleReads.add(read);
    const { mismatches } = classification;
    if (mismatches.length === 0) return;
    reclassified.add(path);
    // A reclassification changes no other module's classification, only what importers
    // read of the kind class.
    const exported = surface(module)!.kindClasses;
    for (const mismatch of mismatches) {
      if (
        exported.has(mismatch.name) &&
        kindClassOf(mismatch.expected) !== kindClassOf(mismatch.actual)
      ) {
        push(path, mismatch.name, "kind");
      }
    }
  };

  while (pending.length > 0) {
    const { module, name, why } = pending.pop()!;
    for (const importer of input.importersOf(module)) {
      if (importer.imported !== name && importer.imported !== "*") continue;
      const path = importer.sourcePath;
      if (why === "trace") {
        check(path);
        const nf = input.moduleAt(path);
        const key =
          nf === undefined ? undefined : importBindingKey(nf, importer.imported!, importer.local);
        const names = key === undefined ? [] : (surface(nf)!.exportsByImport.get(key) ?? []);
        for (const exported of names) push(path, exported, "trace");
      } else if (importer.local === null) {
        push(path, name, "kind");
      } else if (!changed.has(path) && !kindDependents.has(path)) {
        const nf = input.moduleAt(path);
        if (nf !== undefined && referencesImport(nf, importer.local)) kindDependents.add(path);
      }
    }
  }
  return Object.freeze({ reclassified, staleReads, kindDependents });
}
