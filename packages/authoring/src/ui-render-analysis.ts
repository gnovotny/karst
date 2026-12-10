/**
 * UI plan execution-phase analysis. This is preparation evidence, not a render grant.
 * It walks NF and reads the native-fact view (value references and call edges), the same
 * resolved facts native data admission reads. It parses no source.
 * A captured callback is not invoked merely because its owner renders.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  nativeRouteOwnerSlotOfCallV1,
  type NativeCallV1,
  type NativeFactsViewV1,
  type NativeReferenceV1,
  type NativeTargetV1,
} from "@karst/nf-transform";
import {
  childAt,
  childCount,
  declarationLocalNames,
  isRuntimeChild,
  moduleStatements,
  nodeAtPath,
  type NormNode,
} from "@karst/nf-core";
import {
  Binary,
  BoolLit,
  Call,
  ChainCall,
  ChainIndex,
  ChainMember,
  CollectionDecl,
  ComponentDecl,
  Element,
  Cond,
  FunctionLike,
  Ident,
  If,
  ImportDecl,
  Index,
  Logical,
  Member,
  Missing,
  New,
  ObjectLit,
  OptionalChain,
  Param,
  ParamList,
  PatternParam,
  Prop,
  PropRead,
  SideEffectImport,
  StrLit,
  Unary,
  VarDecl,
} from "@karst/nf-core/nodes";

/** A node of one module: its path and absolute occurrence (child indexes from the module root). */
export interface UiRenderLocationV1 {
  readonly path: string;
  readonly occurrence: readonly number[];
}

type UiRenderReason =
  | "browser-global"
  | "action-invocation"
  | "client-state"
  | "context"
  | "opaque-call"
  /**
   * A `@solidjs/router` call that may read the current location, merged params or matches (every
   * Router call outside {@link ROUTER_LOCATION_FREE}). It never changes placement; a server route
   * level whose render closure has it re-renders on every URL change.
   */
  | "router-location"
  /**
   * A read of the analyzed component's props as Router route props: `location`, the `params`
   * object (`params.<key>` for a static key, `params` for a whole or dynamic use), or `escape`
   * when the props object leaves static member reads (aliased, destructured in the body, dynamic
   * element access, passed on). Only a route component's own evidence is interpreted (plan
   * emission): route props carry Router's merged params and location.
   */
  | "route-props";

export interface UiRenderEvidence extends UiRenderLocationV1 {
  readonly reason: UiRenderReason;
  readonly name: string;
  readonly execution: "established" | "possible";
  /** Exact call chain from the entry to the occurrence, including module initializers. */
  readonly via: readonly UiRenderLocationV1[];
}

export interface UiRenderAnalysis {
  readonly entry: UiRenderLocationV1;
  readonly evidence: readonly UiRenderEvidence[];
}

/** One component analysis and every module whose NF it read. */
export interface UiRenderAnalysisWithDependenciesV1 extends UiRenderAnalysis {
  /** A module outside this set cannot change `evidence`: the modules walked and those their resolved rows read. */
  readonly visitedPaths: readonly string[];
}

// Positive browser-only evidence, never an allowlist of all legal globals.
// Node also exposes fetch, URL, navigator and timers; those are deliberately absent.
const BROWSER_GLOBALS = new Set([
  "window",
  "document",
  "HTMLElement",
  "HTMLInputElement",
  "Element",
  "Node",
  "MutationObserver",
  "IntersectionObserver",
  "ResizeObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "getComputedStyle",
  "matchMedia",
]);
const CLIENT_STATE = new Set([
  "createSignal",
  "createStore",
  "createOptimistic",
  "createOptimisticStore",
  "createEffect",
  "createRenderEffect",
  "createTrackedEffect",
  "onSettled",
]);
const RENDER_CALLBACKS = new Set([
  "createMemo",
  "createSignal",
  "createOptimistic",
  "createEffect",
  "createRenderEffect",
  "createRoot",
  "untrack",
  "onCleanup",
]);
const DEFERRED_CALLBACKS = new Set([
  "createEffect",
  "createRenderEffect",
  "createTrackedEffect",
  "onSettled",
  "onCleanup",
]);
/**
 * `@solidjs/router` 2.0.0-next.40 exports whose call cannot read the current location, merged
 * params or matches during a server render. Every other Router call is `router-location`
 * (`useLocation`, `useSearchParams`, `useParams`, `useMatch`, `useRouteMatches`, `useLinkState`
 * and any export added later).
 * - `useNavigate`, `usePreloadRoute`: return functions; reading nothing until called.
 * - `useHref`: `router.renderPath(to)`, the base prefix only.
 * - `useResolvedPath`: `route.resolvePath`, against the route's own matched path (its args).
 * - `useIsRouting`: pending-transition state, never location.
 * - `useInRouter`: whether a Router context encloses the caller.
 * - `useBeforeLeave`, `createBeforeLeave`: leave listeners.
 * - `createRouter`, `defineRoute(s)`, `browserHistory`/`hashHistory`/`memoryHistory`,
 *   `serverRouteComponent`, `int`: route/Router construction.
 * - `intentPreload`, `tapPreload`, `viewportPreload`, `eagerPreload`, `pendingLinks`: Router
 *   config values (link preload strategies, the pending-link plugin), applied by the client Router.
 * - `query`, `revalidate`, `liveQuery`, `action`, `useAction`, `useSubmissions`: data and action
 *   state keyed by their own arguments.
 * - `_mergeSearchString`: a pure string helper.
 */
const ROUTER_LOCATION_FREE = new Set([
  "useNavigate",
  "usePreloadRoute",
  "useHref",
  "useResolvedPath",
  "useIsRouting",
  "useInRouter",
  "useBeforeLeave",
  "createBeforeLeave",
  "createRouter",
  "defineRoute",
  "defineRoutes",
  "browserHistory",
  "hashHistory",
  "memoryHistory",
  "serverRouteComponent",
  "int",
  "intentPreload",
  "tapPreload",
  "viewportPreload",
  "eagerPreload",
  "pendingLinks",
  "query",
  "revalidate",
  "liveQuery",
  "action",
  "useAction",
  "useSubmissions",
  "_mergeSearchString",
]);
/**
 * `@solidjs/router/fs` exports: `fileRoutes(manifest)` and `defineFileRoute(path, config)` are
 * route construction, reading no location.
 */
const ROUTER_FS_CONSTRUCTION = new Set(["fileRoutes", "defineFileRoute"]);
/** `collection(...)` from `karst/db` lowers into a `CollectionDecl`, which keeps no callee. */
const COLLECTION_CALL = "karst/db#collection";

const occurrenceKey = (occurrence: readonly number[]): string => occurrence.join(".");
const key = (location: UiRenderLocationV1): string =>
  `${location.path}\0${occurrenceKey(location.occurrence)}`;

function compareOccurrence(left: readonly number[], right: readonly number[]): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.length - right.length;
}

function sameOccurrence(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((step, index) => step === right[index]);
}

/** A function whose body runs when it is called: every `FunctionLike` kind and a component. */
function isFunction(node: NormNode): boolean {
  return FunctionLike.is(node) || ComponentDecl.is(node);
}

/** `node`'s initializer, when it is a `VarDecl` initialized with a function. */
function functionInitializer(node: NormNode): boolean {
  if (!VarDecl.is(node)) return false;
  const init = VarDecl.init(node);
  return init !== undefined && isFunction(init);
}

/** The callee as authored, for evidence names only (no identity reads it). */
function spell(node: NormNode): string {
  if (Ident.is(node)) return Ident.name(node);
  if (Member.is(node)) return `${spell(Member.object(node))}.${Member.name(node)}`;
  if (PropRead.is(node)) return [PropRead.root(node), ...PropRead.path(node)].join(".");
  return node.kind;
}

/** The value of property `name` of an object literal (`{ name: value }`), if any. */
function objectProperty(options: NormNode | undefined, name: string): NormNode | undefined {
  if (options === undefined || !ObjectLit.is(options)) return undefined;
  for (const property of ObjectLit.properties(options)) {
    if (Prop.is(property) && Prop.key(property) === name) return Prop.value(property);
  }
  return undefined;
}

const isTrue = (node: NormNode | undefined): boolean =>
  node !== undefined && BoolLit.is(node) && BoolLit.value(node) === "true";
const isClient = (node: NormNode | undefined): boolean =>
  node !== undefined && StrLit.is(node) && StrLit.value(node) === "client";

interface PackageCalleeV1 {
  readonly packageName: string;
  readonly exportName: string;
}

/**
 * The module-level Router declarations of `path` (`const Router = createRouter({ routes })`),
 * local name by statement index. The Router renders its table's components as route levels, each
 * analyzed and placed on its own (sealing: `routeHydratedPlacementV1`): a `<Router>` tag is no
 * component crossing, and analyzing its renderer does not initialize the modules only its table
 * imports. A client reader of the Router still names the table's components in browser code, so
 * placement's value reach keeps them client.
 */
export function uiRouterDeclarationsV1(
  view: NativeFactsViewV1,
  path: string,
): ReadonlyMap<number, string> {
  const routers = new Map<number, string>();
  const module = view.moduleAt(path);
  if (module === undefined) return routers;
  // Only a module that imports `createRouter` calls it; others skip the call facts.
  const importsCreateRouter = moduleStatements(module).some((statement) => {
    if (!ImportDecl.is(statement) || ImportDecl.target(statement) !== "@solidjs/router")
      return false;
    for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1)
      if (ImportDecl.bindingImported(statement, index) === "createRouter") return true;
    return false;
  });
  if (!importsCreateRouter) return routers;
  for (const call of view.calls(path)) {
    const native = call.native;
    if (
      native?.kind !== "native" ||
      native.package !== "@solidjs/router" ||
      native.export !== "createRouter"
    )
      continue;
    const slot = nativeRouteOwnerSlotOfCallV1(module, path, call.occurrence);
    if (slot !== undefined) routers.set(call.occurrence[0]!, slot.slice(slot.lastIndexOf("#") + 1));
  }
  return routers;
}

/** One module's NF and its view rows, indexed by occurrence; shared by every analysis of one view. */
interface ModuleIndexV1 {
  readonly module: NormNode;
  readonly references: ReadonlyMap<string, NativeReferenceV1>;
  readonly calls: ReadonlyMap<string, NativeCallV1>;
  /** Local names of import bindings some value reference outside a Router table reads. */
  readonly usedImports: ReadonlySet<string>;
  /** Import bindings only Router tables read: initializing the module does not walk their modules. */
  readonly routerImports: ReadonlySet<string>;
  /** Statement indexes of the module's Router declarations (`uiRouterDeclarationsV1`). */
  readonly routers: ReadonlyMap<number, string>;
  /** Top-level statement index per declared local name (DeclKey → statement). */
  readonly statements: ReadonlyMap<string, number>;
  /** Modules other than this one whose NF the resolved rows read. */
  readonly reads: ReadonlySet<string>;
}

/**
 * Shared analyzer for one native-fact view. A module's view rows are indexed once, when an
 * analysis first reaches it; each analysis reports the modules it read.
 */
export function createUiRenderAnalyzerV1(input: {
  readonly view: NativeFactsViewV1;
  /** One call per module initializer walked by one analysis. */
  readonly onModuleWalk?: (path: string) => void;
}): Readonly<{ analyze(entry: UiRenderLocationV1): UiRenderAnalysisWithDependenciesV1 }> {
  const { view } = input;
  const indexes = new Map<string, ModuleIndexV1>();
  const indexOf = (path: string): ModuleIndexV1 => {
    const cached = indexes.get(path);
    if (cached !== undefined) return cached;
    const module = view.moduleAt(path);
    if (module === undefined) throw new TypeError(`UI render source module is absent: ${path}`);
    const references = new Map<string, NativeReferenceV1>();
    const usedImports = new Set<string>();
    const tableImports = new Set<string>();
    const routers = uiRouterDeclarationsV1(view, path);
    for (const reference of view.references(path)) {
      references.set(occurrenceKey(reference.occurrence), reference);
      if (reference.binding?.kind !== "import") continue;
      if (routers.has(reference.occurrence[0]!)) tableImports.add(reference.name);
      else usedImports.add(reference.name);
    }
    const routerImports = new Set([...tableImports].filter((name) => !usedImports.has(name)));
    const statements = new Map<string, number>();
    moduleStatements(module).forEach((statement, index) => {
      for (const name of declarationLocalNames(statement)) statements.set(name, index);
    });
    const index: ModuleIndexV1 = Object.freeze({
      module,
      references,
      calls: new Map(view.calls(path).map((call) => [occurrenceKey(call.occurrence), call])),
      usedImports,
      routerImports,
      routers,
      statements,
      reads: view.reads(path),
    });
    indexes.set(path, index);
    return index;
  };
  /** The node a resolved target names, as a location; undefined for a package, binding or nothing. */
  const locate = (target: NativeTargetV1 | undefined): UiRenderLocationV1 | undefined => {
    if (target === undefined) return undefined;
    if (target.kind === "site") return { path: target.path, occurrence: target.occurrence };
    if (target.kind !== "decl") return undefined;
    const statement = indexOf(target.key.modulePath).statements.get(target.key.localName);
    return statement === undefined
      ? undefined
      : { path: target.key.modulePath, occurrence: [statement, ...target.within] };
  };
  return Object.freeze({ analyze: (entry: UiRenderLocationV1) => analyzeEntry(entry) });

  function analyzeEntry(entry: UiRenderLocationV1): UiRenderAnalysisWithDependenciesV1 {
    const visitedPaths = new Set<string>();
    const read = (path: string): ModuleIndexV1 => {
      const index = indexOf(path);
      if (!visitedPaths.has(path)) {
        visitedPaths.add(path);
        for (const other of index.reads) visitedPaths.add(other);
      }
      return index;
    };
    const nodeOf = (location: UiRenderLocationV1): NormNode | undefined =>
      nodeAtPath(read(location.path).module, location.occurrence);
    const referenceAt = (
      path: string,
      occurrence: readonly number[],
    ): NativeReferenceV1 | undefined => read(path).references.get(occurrenceKey(occurrence));
    /** A package export the callee names through a direct import binding (`f()` or `ns.f()`). */
    const packageCallee = (
      path: string,
      occurrence: readonly number[],
      callee: NormNode,
    ): PackageCalleeV1 | undefined => {
      const reference = Ident.is(callee)
        ? referenceAt(path, occurrence)
        : Member.is(callee) && Ident.is(Member.object(callee))
          ? referenceAt(path, [...occurrence, Member.slots.object])
          : undefined;
      if (reference?.binding?.kind !== "import" || reference.value.kind !== "package")
        return undefined;
      if (Ident.is(callee))
        return { packageName: reference.value.package, exportName: reference.value.export };
      return reference.value.export === "*" && Member.is(callee)
        ? { packageName: reference.value.package, exportName: Member.name(callee) }
        : undefined;
    };
    /** The call's package classification (the view's), else its direct package callee. */
    const nativeOf = (
      path: string,
      occurrence: readonly number[],
      node: NormNode,
    ): PackageCalleeV1 | undefined => {
      const native = read(path).calls.get(occurrenceKey(occurrence))?.native;
      if (native !== null && native !== undefined)
        return { packageName: native.package, exportName: native.export };
      return Call.is(node)
        ? packageCallee(path, [...occurrence, Call.slots.callee], Call.callee(node))
        : undefined;
    };
    // Only fold facts fixed by the server environment. No authored expression is evaluated.
    const serverBoolean = (
      path: string,
      occurrence: readonly number[],
      node: NormNode,
    ): boolean | undefined => {
      if (BoolLit.is(node)) return BoolLit.value(node) === "true";
      if (Unary.is(node) && Unary.op(node) === "!") {
        const value = serverBoolean(
          path,
          [...occurrence, Unary.slots.operand],
          Unary.operand(node),
        );
        return value === undefined ? undefined : !value;
      }
      if (!Binary.is(node)) return undefined;
      const operands = [
        { slot: Binary.slots.left, node: Binary.left(node) },
        { slot: Binary.slots.right, node: Binary.right(node) },
      ];
      const type = operands.find((part) => Unary.is(part.node) && Unary.op(part.node) === "typeof");
      const literal = operands.find((part) => StrLit.is(part.node));
      if (
        type === undefined ||
        literal === undefined ||
        !Unary.is(type.node) ||
        !StrLit.is(literal.node)
      )
        return undefined;
      const operand = Unary.operand(type.node);
      if (!Ident.is(operand) || !BROWSER_GLOBALS.has(Ident.name(operand))) return undefined;
      // A local binding of that name is no browser global.
      if (
        (referenceAt(path, [...occurrence, type.slot, Unary.slots.operand])?.binding ?? null) !==
        null
      )
        return undefined;
      const equal = StrLit.value(literal.node) === "undefined";
      switch (Binary.op(node)) {
        case "==":
        case "===":
          return equal;
        case "!=":
        case "!==":
          return !equal;
        default:
          return undefined;
      }
    };
    let execution: UiRenderEvidence["execution"] = "established";
    const possibly = (run: () => void): void => {
      const before = execution;
      execution = "possible";
      try {
        run();
      } finally {
        execution = before;
      }
    };
    /**
     * Inside a captured callback (a JSX child or prop arrow, a handler): Solid may call it during the
     * render (`{() => props.location.pathname}` is), so its Router location reads still mark the
     * level. Only those are recorded: marking a level that reads location only in a handler costs a
     * re-render, while missing a render-time read would keep stale content under a new URL.
     */
    let captured = false;
    /**
     * Walking a module initializer's top-level statements: a function declared there runs only when
     * something reaches it, through a call or a value reference that the render walk follows.
     */
    let moduleScope = false;
    const inCapture = (run: () => void): void => {
      const before = captured;
      captured = true;
      try {
        possibly(run);
      } finally {
        captured = before;
      }
    };
    const result: UiRenderEvidence[] = [];
    const reported = new Set<string>();
    /**
     * The member read applied to the value at `occurrence` (with `segment`: after that child of the
     * optional chain there): its name for a static member access or string-literal element access,
     * null for a dynamic one, and where its result is. Undefined when no member is read.
     */
    const memberAt = (
      path: string,
      occurrence: readonly number[],
      segment?: number,
    ):
      | { readonly member: string | null; readonly next: readonly [readonly number[], number?] }
      | undefined => {
      const module = read(path).module;
      if (segment !== undefined) {
        const chain = nodeAtPath(module, occurrence);
        if (chain === undefined) return undefined;
        if (segment + 1 >= childCount(chain)) return memberAt(path, occurrence);
        const next = childAt(chain, segment + 1);
        if (ChainMember.is(next))
          return { member: ChainMember.name(next), next: [occurrence, segment + 1] };
        if (!ChainIndex.is(next)) return undefined;
        const index = ChainIndex.index(next);
        return {
          member: StrLit.is(index) ? StrLit.value(index) : null,
          next: [occurrence, segment + 1],
        };
      }
      if (occurrence.length === 0) return undefined;
      const at = occurrence.slice(0, -1);
      const parent = nodeAtPath(module, at);
      const slot = occurrence.at(-1);
      if (parent === undefined) return undefined;
      if (Member.is(parent) && slot === Member.slots.object)
        return { member: Member.name(parent), next: [at] };
      if (Index.is(parent) && slot === Index.slots.object) {
        const index = Index.index(parent);
        return { member: StrLit.is(index) ? StrLit.value(index) : null, next: [at] };
      }
      if (OptionalChain.is(parent) && slot === OptionalChain.slots.base)
        return memberAt(path, at, slot);
      return undefined;
    };
    /** The route-props reads of one `params` object use, at `position`. */
    const paramsUse = (path: string, position: readonly [readonly number[], number?]): string => {
      const member = memberAt(path, ...position)?.member;
      return typeof member === "string" ? `params.${member}` : "params";
    };
    /**
     * The route-props evidence of one read of the component's props: an identifier bound to its
     * props parameter, by its parameter path (`[]` the props object, `["params"]` a destructured
     * member), or a lowered `PropRead` (`props.params.id`, `params.id`), by its prop path.
     */
    const routePropsRead = (
      path: string,
      occurrence: readonly number[],
      node: NormNode,
    ): string | undefined => {
      if (path !== entry.path || (!Ident.is(node) && !PropRead.is(node))) return undefined;
      const binding = referenceAt(path, occurrence)?.binding;
      if (
        binding === undefined ||
        binding === null ||
        binding.kind !== "parameter" ||
        binding.parameterIndex !== 0 ||
        !sameOccurrence(binding.owner, entry.occurrence)
      )
        return undefined;
      const parameterPath = PropRead.is(node)
        ? [PropRead.root(node), ...PropRead.path(node)]
        : binding.parameterPath;
      // A rest or dynamic computed binding: the props object escaped static reads.
      if (parameterPath === null) return "escape";
      if (parameterPath.length === 0) {
        const use = memberAt(path, occurrence);
        if (use === undefined || use.member === null) return "escape";
        if (use.member === "location") return "location";
        if (use.member === "params") return paramsUse(path, use.next);
        // `children`, `data`: no Router location state; other names are not route props.
        return undefined;
      }
      const [head, next] = parameterPath;
      if (head === "location") return "location";
      // `children` and `data` carry no Router location state; other names are not route props.
      if (head !== "params") return undefined;
      return next === undefined ? paramsUse(path, [occurrence]) : `params.${String(next)}`;
    };
    const visited = new Set<string>();
    const initialized = new Set<string>();
    const report = (
      reason: UiRenderReason,
      name: string,
      at: UiRenderLocationV1,
      via: readonly UiRenderLocationV1[],
    ): void => {
      if (captured && reason !== "router-location" && reason !== "route-props") return;
      const id = `${reason}:${execution}:${key(at)}`;
      if (reported.has(id)) return;
      reported.add(id);
      result.push(Object.freeze({ ...at, reason, name, execution, via: Object.freeze([...via]) }));
    };
    const enter = (target: UiRenderLocationV1, via: readonly UiRenderLocationV1[]): void => {
      const id = `${captured ? "captured:" : ""}${execution}:${key(target)}`;
      if (visited.has(id)) return;
      const node = nodeOf(target);
      if (node === undefined) throw new TypeError(`UI render entry is not in exact NF: ${id}`);
      visited.add(id);
      // A captured scan records only location reads; module initialization is the ordinary walk's.
      if (!captured) initialize(target.path, via);
      const outerScope = moduleScope;
      moduleScope = false;
      try {
        enterBody(target, node, via);
      } finally {
        moduleScope = outerScope;
      }
    };
    /** Parameter defaults and the body of a function node: what calling it runs. */
    const runFunction = (
      path: string,
      occurrence: readonly number[],
      node: NormNode,
      via: readonly UiRenderLocationV1[],
    ): void => {
      if (FunctionLike.is(node)) {
        const params = FunctionLike.params(node);
        if (ParamList.is(params)) {
          for (let index = 0; index < ParamList.paramCount(params); index += 1) {
            const parameter = ParamList.param(params, index);
            const at = [...occurrence, FunctionLike.slots.params, index];
            // Parameter defaults execute on entry; merely declaring a callback does not.
            if (Param.is(parameter) && Param.default(parameter) !== undefined) {
              possibly(() =>
                visit(
                  path,
                  [...at, Param.slots.default],
                  Param.default(parameter)!,
                  parameter,
                  via,
                ),
              );
            } else if (
              PatternParam.is(parameter) &&
              PatternParam.default(parameter) !== undefined
            ) {
              possibly(() =>
                visit(
                  path,
                  [...at, PatternParam.slots.default],
                  PatternParam.default(parameter)!,
                  parameter,
                  via,
                ),
              );
            }
          }
        }
        visit(path, [...occurrence, FunctionLike.slots.body], FunctionLike.body(node), node, via);
      } else if (ComponentDecl.is(node)) {
        visit(
          path,
          [...occurrence, ComponentDecl.bodySlot(node)],
          ComponentDecl.body(node),
          node,
          via,
        );
      }
    };
    const enterBody = (
      target: UiRenderLocationV1,
      node: NormNode,
      via: readonly UiRenderLocationV1[],
    ): void => {
      const { path, occurrence } = target;
      const native = Call.is(node) ? nativeOf(path, occurrence, node) : undefined;
      if (isFunction(node)) {
        runFunction(path, occurrence, node, via);
      } else if (
        Call.is(node) &&
        native?.packageName === "solid-js" &&
        native.exportName === "createMemo"
      ) {
        // Reading a memo executes its computation even when creation was lazy.
        if (Call.argCount(node) > 1 && isClient(objectProperty(Call.arg(node, 1), "ssrSource")))
          return;
        const compute = Call.argCount(node) > 0 ? Call.arg(node, 0) : undefined;
        if (compute !== undefined && isFunction(compute))
          enter({ path, occurrence: [...occurrence, Call.argSlot(node, 0)] }, via);
        else report("opaque-call", "memo-read", target, via);
      } else if (VarDecl.is(node) && VarDecl.init(node) !== undefined) {
        enter({ path, occurrence: [...occurrence, VarDecl.slots.init] }, via);
      } else {
        const parent =
          occurrence.length === 0
            ? undefined
            : nodeAtPath(read(path).module, occurrence.slice(0, -1));
        visit(path, occurrence, node, parent, via);
      }
    };
    const initialize = (path: string, via: readonly UiRenderLocationV1[]): void => {
      const initialization = `${execution}:${path}`;
      if (initialized.has(initialization)) return;
      initialized.add(initialization);
      input.onModuleWalk?.(path);
      const { module, usedImports, routerImports } = read(path);
      const statements = moduleStatements(module);
      for (const statement of statements) {
        // `import "./poly"` runs that module's initializer; a stylesheet import runs no code.
        if (SideEffectImport.is(statement)) {
          if (
            SideEffectImport.targetKind(statement) === "project" &&
            !SideEffectImport.target(statement).endsWith(".css")
          ) {
            initialize(SideEffectImport.target(statement), via);
          }
          continue;
        }
        if (
          !ImportDecl.is(statement) ||
          ImportDecl.typeOnly(statement) ||
          ImportDecl.targetKind(statement) !== "project"
        )
          continue;
        const target = ImportDecl.target(statement);
        // A named re-export evaluates its module like an import does.
        if (statement.exported === true) {
          initialize(target, via);
          continue;
        }
        for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
          if (ImportDecl.bindingMode(statement, index) === "type") continue;
          if (routerImports.has(ImportDecl.bindingLocal(statement, index))) continue;
          // TypeScript can elide an unused named import. Source evidence alone
          // does not establish that its module initializer runs in either build.
          if (usedImports.has(ImportDecl.bindingLocal(statement, index))) initialize(target, via);
          else possibly(() => initialize(target, via));
        }
      }
      const outerScope = moduleScope;
      moduleScope = true;
      try {
        statements.forEach((statement, index) => visit(path, [index], statement, module, via));
      } finally {
        moduleScope = outerScope;
      }
    };
    /** A call's effect once its callee and arguments are visited. */
    const call = (
      path: string,
      occurrence: readonly number[],
      shape: Readonly<{
        callee: NormNode | undefined;
        /** The callee when it is an `Ident` whose reference may name a declaration. */
        calleeReference: NativeReferenceV1 | undefined;
        native: PackageCalleeV1 | undefined;
        args: readonly { readonly occurrence: readonly number[]; readonly node: NormNode }[];
      }>,
      via: readonly UiRenderLocationV1[],
    ): void => {
      const at: UiRenderLocationV1 = { path, occurrence };
      const edge = read(path).calls.get(occurrenceKey(occurrence))?.edge ?? null;
      const name = (): string => (shape.callee === undefined ? "call" : spell(shape.callee));
      const { native } = shape;
      if (edge?.kind === "action-call") {
        report("action-invocation", name(), at, via);
      } else if (edge?.kind === "direct-call") {
        const target = locate(edge.target);
        if (target !== undefined) enter(target, [...via, at]);
      } else if (native !== undefined) {
        if (native.packageName === "solid-js") {
          if (CLIENT_STATE.has(native.exportName))
            report("client-state", native.exportName, at, via);
          if (native.exportName === "useContext" || native.exportName === "createContext")
            report("context", native.exportName, at, via);
          if (RENDER_CALLBACKS.has(native.exportName)) {
            const effect =
              native.exportName === "createEffect" || native.exportName === "createRenderEffect";
            const options = shape.args[effect ? 2 : 1]?.node;
            const clientSource = isClient(objectProperty(options, "ssrSource"));
            const eager =
              native.exportName !== "createMemo" || !isTrue(objectProperty(options, "lazy"));
            const invokeArgument = (index: number): void => {
              const argument = shape.args[index];
              if (argument === undefined) return;
              if (isFunction(argument.node))
                enter({ path, occurrence: argument.occurrence }, [...via, at]);
              else {
                const target = Ident.is(argument.node)
                  ? locate(referenceAt(path, argument.occurrence)?.value)
                  : undefined;
                if (target !== undefined) enter(target, [...via, at]);
                else report("opaque-call", native.exportName, at, via);
              }
            };
            if (!clientSource && eager) {
              // RC5 createEffect runs its compute on the server, but not its effect.
              invokeArgument(0);
              if (
                native.exportName === "createRenderEffect" &&
                !isTrue(objectProperty(options, "defer"))
              )
                invokeArgument(1);
            }
          } else if (
            !DEFERRED_CALLBACKS.has(native.exportName) &&
            !CLIENT_STATE.has(native.exportName)
          ) {
            report("opaque-call", native.exportName, at, via);
          }
        } else if (
          native.packageName === "karst/reactive-data" &&
          (native.exportName === "withLiveRefresh" || native.exportName === "withOptimism")
        ) {
          // These exact Karst constructors preserve query/action identity at module
          // initialization. Their callbacks are captured; invocation belongs to the
          // selected component, not every server component importing its module.
        } else if (native.packageName === "@solidjs/router") {
          if (!ROUTER_LOCATION_FREE.has(native.exportName))
            report("router-location", native.exportName, at, via);
        } else if (
          native.packageName === "@solidjs/router/fs" &&
          ROUTER_FS_CONSTRUCTION.has(native.exportName)
        ) {
          // Route construction: the manifest and configuration values are captured, never rendered.
        } else if (
          native.packageName === "karst/catalog" &&
          (native.exportName === "readableLabel" || native.exportName === "pluralLabel")
        ) {
          // Pure string functions: the same label on the server and in the browser.
        } else {
          report("opaque-call", `${native.packageName}#${native.exportName}`, at, via);
        }
      } else if (edge?.kind !== "query-read") {
        const target = locate(shape.calleeReference?.value);
        if (target !== undefined) enter(target, [...via, at]);
        else report("opaque-call", name(), at, via);
      }
    };
    const visitChildren = (
      path: string,
      occurrence: readonly number[],
      node: NormNode,
      via: readonly UiRenderLocationV1[],
    ): void => {
      for (let index = 0; index < childCount(node); index += 1) {
        if (isRuntimeChild(node, index))
          visit(path, [...occurrence, index], childAt(node, index), node, via);
      }
    };
    const visit = (
      path: string,
      occurrence: readonly number[],
      node: NormNode,
      parent: NormNode | undefined,
      via: readonly UiRenderLocationV1[],
    ): void => {
      if (Missing.is(node)) return;
      if (isFunction(node)) {
        // An authored Router calls its render prop (the layout) while it renders.
        if (!moduleScope && parent !== undefined && Element.is(parent)) {
          const tag = referenceAt(path, occurrence.slice(0, -1));
          const target = tag?.form === "jsx-tag" ? tag.value : undefined;
          if (target?.kind === "decl") {
            const index = read(target.key.modulePath);
            const statement = index.statements.get(target.key.localName);
            if (statement !== undefined && index.routers.has(statement)) {
              runFunction(path, occurrence, node, via);
              return;
            }
          }
        }
        // Declaring a callback does not run it; only its Router location reads count (above). A
        // module-scope function counts only where the render reaches it (a call or a reference).
        if (!moduleScope) inCapture(() => runFunctionBody(path, occurrence, node, via));
        return;
      }
      const at: UiRenderLocationV1 = { path, occurrence };
      // `typeof document` is itself safe on the server. A subsequent actual read is not.
      if (Unary.is(node) && Unary.op(node) === "typeof" && Ident.is(Unary.operand(node))) return;
      const reference = Ident.is(node) ? referenceAt(path, occurrence) : undefined;
      if (
        Ident.is(node) &&
        reference?.form === "ident" &&
        reference.binding === null &&
        BROWSER_GLOBALS.has(Ident.name(node))
      ) {
        report("browser-global", Ident.name(node), at, via);
      }
      const routeProps = routePropsRead(path, occurrence, node);
      if (routeProps !== undefined) report("route-props", routeProps, at, via);
      // A function passed by reference (`<p>{crumb}</p>`, a callback argument) may run during the
      // render, like an inline one. A call's callee takes its own path.
      const slot = occurrence.at(-1);
      const callee =
        parent !== undefined &&
        ((Call.is(parent) && slot === Call.slots.callee) ||
          (New.is(parent) && slot === New.slots.callee));
      if (!moduleScope && reference !== undefined && !callee) {
        const target = locate(reference.value);
        const declared = target === undefined ? undefined : nodeOf(target);
        // Only a function value: a reference to any other binding reads a value the walk already saw.
        if (
          target !== undefined &&
          declared !== undefined &&
          (isFunction(declared) || functionInitializer(declared))
        ) {
          inCapture(() => enter(target, via));
        }
      }
      if (If.is(node) || Cond.is(node)) {
        const slots = If.is(node) ? If.slots : Cond.slots;
        const test = If.is(node) ? If.test(node) : Cond.is(node) ? Cond.test(node) : undefined;
        const yes = If.is(node)
          ? If.consequent(node)
          : Cond.is(node)
            ? Cond.consequent(node)
            : undefined;
        const no = If.is(node)
          ? If.alternate(node)
          : Cond.is(node)
            ? Cond.alternate(node)
            : undefined;
        visit(path, [...occurrence, slots.test], test!, node, via);
        const choice = serverBoolean(path, [...occurrence, slots.test], test!);
        const visitYes = (): void =>
          visit(path, [...occurrence, slots.consequent], yes!, node, via);
        const visitNo = (): void => {
          if (no !== undefined) visit(path, [...occurrence, slots.alternate], no, node, via);
        };
        if (choice === undefined)
          possibly(() => {
            visitYes();
            visitNo();
          });
        else if (choice) visitYes();
        else visitNo();
        return;
      }
      if (Logical.is(node) && (Logical.op(node) === "&&" || Logical.op(node) === "||")) {
        const left = [...occurrence, Logical.slots.left];
        visit(path, left, Logical.left(node), node, via);
        const value = serverBoolean(path, left, Logical.left(node));
        const right = (): void =>
          visit(path, [...occurrence, Logical.slots.right], Logical.right(node), node, via);
        if (value === undefined) possibly(right);
        else if (value === (Logical.op(node) === "&&")) right();
        return;
      }
      if (Call.is(node)) {
        const calleeAt = [...occurrence, Call.slots.callee];
        const calleeNode = Call.callee(node);
        const args = Array.from({ length: Call.argCount(node) }, (_, index) => ({
          occurrence: [...occurrence, Call.argSlot(node, index)],
          node: Call.arg(node, index) as NormNode,
        }));
        const shape = {
          callee: calleeNode,
          calleeReference: Ident.is(calleeNode) ? referenceAt(path, calleeAt) : undefined,
          native: nativeOf(path, occurrence, node),
          args,
        };
        visit(path, calleeAt, calleeNode, node, via);
        // Arguments are evaluated now; function values remain captures until a known call uses them.
        for (const argument of args) visit(path, argument.occurrence, argument.node, node, via);
        call(path, occurrence, shape, via);
        return;
      }
      if (OptionalChain.is(node)) {
        visitChildren(path, occurrence, node, via);
        // Each optional call segment is a call: the view anchors the last on the chain, others on their segment.
        const base = OptionalChain.base(node);
        const last = childCount(node) - 1;
        for (let index = 0; index < childCount(node); index += 1) {
          const segment = childAt(node, index);
          if (!ChainCall.is(segment)) continue;
          const segmentAt = [...occurrence, index];
          const first = index === OptionalChain.slots.base + 1;
          const native = read(path).calls.get(
            occurrenceKey(index === last ? occurrence : segmentAt),
          )?.native;
          call(
            path,
            index === last ? occurrence : segmentAt,
            {
              callee: first ? base : undefined,
              calleeReference:
                first && Ident.is(base)
                  ? referenceAt(path, [...occurrence, OptionalChain.slots.base])
                  : undefined,
              native:
                native === null || native === undefined
                  ? undefined
                  : { packageName: native.package, exportName: native.export },
              args: Array.from({ length: ChainCall.argCount(segment) }, (_, arg) => ({
                occurrence: [...segmentAt, ChainCall.argSlot(segment, arg)],
                node: ChainCall.arg(segment, arg) as NormNode,
              })),
            },
            via,
          );
        }
        return;
      }
      if (CollectionDecl.is(node)) {
        visitChildren(path, occurrence, node, via);
        report("opaque-call", COLLECTION_CALL, at, via);
        return;
      }
      visitChildren(path, occurrence, node, via);
    };
    /** A captured function's body (its parameter defaults are not run by declaring it). */
    const runFunctionBody = (
      path: string,
      occurrence: readonly number[],
      node: NormNode,
      via: readonly UiRenderLocationV1[],
    ): void => {
      if (FunctionLike.is(node))
        visit(path, [...occurrence, FunctionLike.slots.body], FunctionLike.body(node), node, via);
      else if (ComponentDecl.is(node))
        visit(
          path,
          [...occurrence, ComponentDecl.bodySlot(node)],
          ComponentDecl.body(node),
          node,
          via,
        );
    };
    enter(entry, []);
    return Object.freeze({
      entry: Object.freeze({ path: entry.path, occurrence: Object.freeze([...entry.occurrence]) }),
      evidence: Object.freeze(
        result.sort(
          (a, b) =>
            canonicalBytewiseCompare(a.path, b.path) ||
            compareOccurrence(a.occurrence, b.occurrence) ||
            canonicalBytewiseCompare(a.reason, b.reason),
        ),
      ),
      visitedPaths: Object.freeze([...visitedPaths].sort(canonicalBytewiseCompare)),
    });
  }
}

/**
 * Analyze only execution reachable from a concrete component/preload entry.
 * Unknown callees remain ordinary SSR candidates, with explicit uncertainty.
 * They never acquire a purity certificate or become browser-only by default.
 */
export function analyzeUiRender(input: {
  readonly view: NativeFactsViewV1;
  readonly entry: UiRenderLocationV1;
}): UiRenderAnalysis {
  const { entry, evidence } = createUiRenderAnalyzerV1({ view: input.view }).analyze(input.entry);
  return Object.freeze({ entry, evidence });
}
