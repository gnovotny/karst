/** UI plan preparation owner. No consumer may execute this intermediate projection. */
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  FILE_ROUTE_MANIFEST_SPECIFIER,
  nativeFactsViewV1,
  type NativeFactsViewV1,
  type NativeTargetV1,
  type NormProject,
} from "@karst/nf-transform";
import { childAt, declarationLocalNames, moduleStatements, type NormNode } from "@karst/nf-core";
import {
  Arrow,
  Attr,
  Block,
  Call,
  ComponentDecl,
  Element,
  Ident,
  ImportDecl,
  Member,
  ObjectLit,
  Param,
  ParamList,
  Prop,
  Return,
} from "@karst/nf-core/nodes";
import type {
  AuthoredDeclarationRef,
  AuthoredNormKind,
  AuthoredSiteRef,
  AuthoredSiteRosterRow,
} from "@karst/atlas";
import {
  AuthoredSiteRosterDerivationError,
  deriveAuthenticatedAuthoredSiteRows,
} from "./authored-site-occurrences";
import {
  createUiRenderAnalyzerV1,
  uiRouterDeclarationsV1,
  type UiRenderEvidence,
} from "./ui-render-analysis";

export interface PreparedUiDeclarationV1 {
  readonly declaration: AuthoredDeclarationRef;
  readonly site: AuthoredSiteRef;
  /** Ownership after initial rendering and handoff. */
  readonly placement: "server" | "client";
  readonly initial: "ssr" | "client-only";
  readonly evidence: readonly UiRenderEvidence[];
  readonly reasons: readonly (
    | "event-or-ref"
    | "shared-input"
    | "context-scope"
    | "client-parent"
    | "client-value"
    | "unresolved-component"
    | "repeated-owner"
    | "client-route"
  )[];
}

export interface PreparedUiCrossingV1 {
  readonly site: AuthoredSiteRef;
  readonly parent: AuthoredDeclarationRef;
  readonly child: AuthoredDeclarationRef;
  /** One exact row value or proved scalar input; null coarsens its native parent. */
  readonly inputs:
    | readonly {
        readonly name: string;
        readonly kind: "string" | "number" | "boolean" | "null" | "native-data";
      }[]
    | null;
  readonly key: "single" | "entity";
  /** A property path into the one row input, equal to native For's keyed expression. */
  readonly entityKey?: Readonly<{ readonly input: string; readonly path: readonly string[] }>;
}

export interface PreparedUiPlacementV1 {
  readonly revision: 1;
  readonly declarations: readonly PreparedUiDeclarationV1[];
  readonly crossings: readonly PreparedUiCrossingV1[];
  /** Candidate only: the compiler must supply occurrence and handoff evidence before sealing. */
  readonly revealCandidates: readonly AuthoredSiteRef[];
  readonly authoredRegions: readonly {
    readonly site: AuthoredSiteRef;
    readonly kind: "Loading" | "Reveal" | "Errored";
  }[];
  /**
   * How components render an authored Router (`<Router>` of a `createRouter` const); null when
   * none does. `passThrough` is the one component whose whole render is `<Router />` or
   * `<Router>{(props) => props.children}</Router>` of a Router whose options are only `routes`,
   * `base` and `preloadLinks`, and that no other component renders or code names (so it is the
   * client entry), null otherwise. Sealing levels route documents only under it
   * (`UiPlanV1.routeChrome`).
   */
  readonly router: { readonly passThrough: AuthoredDeclarationRef | null } | null;
}

/** One component's render analysis and the NF id of every module it read (absent: `null`). */
interface UiPlacementAnalysisV1 {
  readonly evidence: readonly UiRenderEvidence[];
  readonly modules: ReadonlyMap<string, string | null>;
}

interface PreparationOrigin {
  readonly rows: readonly AuthoredSiteRosterRow[];
  /** Keyed by declaration identity; reusable while every module it read has the same NF. */
  readonly analyses: ReadonlyMap<string, UiPlacementAnalysisV1>;
}
const ORIGINS = new WeakMap<PreparedUiPlacementV1, PreparationOrigin>();

export interface UiPlacementPreparationOptionsV1 {
  /** Complete current roster rows; defaults to the authenticated roster of the project. */
  readonly rows?: readonly AuthoredSiteRosterRow[];
  /** The native-fact view over the project's NF; defaults to a view of `project`. */
  readonly view?: NativeFactsViewV1;
  /**
   * Retained predecessor preparation. Each retained component analysis whose read modules
   * all have the same NF is reused; every other component is re-analyzed. Ownership
   * propagation always runs over the complete current graph, so an edited caller re-derives
   * its unchanged callees as well as its callers.
   */
  readonly previous?: PreparedUiPlacementV1;
  /** One event per component render analysis actually performed. */
  readonly observeAnalysis?: (path: string) => void;
  /**
   * One event per module initializer walked by a performed analysis. A re-analyzed ancestor
   * walks its whole reachable import graph; this makes that O(reachable modules) cost visible.
   */
  readonly observeModuleWalk?: (path: string) => void;
  /**
   * Under file pages, each page and layout module. A value read of the generated
   * `virtual:file-routes` manifest reads each one's default component, as a declared Router
   * tree reads the components it names.
   */
  readonly filePageModules?: readonly string[];
  /**
   * Modules the client compile omits (HTTP handler modules and what only they reach).
   * No client module renders their components, so none is placed.
   */
  readonly omittedPaths?: ReadonlySet<string>;
}

export function uiPlacementOriginV1(projection: PreparedUiPlacementV1): PreparationOrigin {
  const origin = ORIGINS.get(projection);
  if (origin === undefined)
    throw new AuthoredSiteRosterDerivationError("UI placement lacks its preparation origin");
  return origin;
}

/**
 * Bind a restart snapshot's placement to its preparation origin: the restored analyses, keyed as
 * `prepareUiPlacementV1` keys them, over the current roster rows.
 */
export function restoreUiPlacementV1(
  projection: PreparedUiPlacementV1,
  rows: readonly AuthoredSiteRosterRow[],
  analyses: PreparationOrigin["analyses"],
): void {
  ORIGINS.set(projection, Object.freeze({ rows, analyses }));
}

function declarationKey(ref: AuthoredDeclarationRef): string {
  return `${ref.modulePath}\0${ref.scope === "component" ? ref.componentName : ""}\0${ref.localName}`;
}

function siteKey(ref: AuthoredSiteRef): string {
  return `${ref.container.kind === "module" ? ref.container.modulePath : declarationKey(ref.container.declaration)}\0${ref.siteId}`;
}

function pathOf(ref: AuthoredSiteRef): string {
  return ref.container.kind === "module"
    ? ref.container.modulePath
    : ref.container.declaration.modulePath;
}

/**
 * Occurrence-path parents whose children may render more than once or not at all. Typed by the
 * roster vocabulary so a removed kind fails to compile.
 */
const DYNAMIC_OCCURRENCE_PARENT_KINDS: ReadonlySet<AuthoredNormKind> = new Set<AuthoredNormKind>([
  "Arrow",
  "FunctionExpr",
  "ForOf",
  "For",
  "While",
  "Cond",
  "If",
  "Case",
  "Default",
]);

function nodeOf(files: ReadonlyMap<string, NormNode>, row: AuthoredSiteRosterRow): NormNode {
  let node = files.get(pathOf(row.ref));
  // Occurrence-path steps are raw child indexes.
  for (const step of row.occurrencePath)
    node = node === undefined ? undefined : childAt(node, step.index);
  if (node === undefined || node.id !== row.contentId) {
    throw new AuthoredSiteRosterDerivationError(
      "UI source occurrence does not match normalized input",
    );
  }
  return node;
}

/**
 * An element carrying a `ref` or an event handler: it needs an owner that hydrates. An authored
 * `ref={…}` is an `Attr` named `ref`; `Element.ref` is the lowered wire of a platform ref.
 */
function hasEventOrRef(node: NormNode): boolean {
  return (
    Element.is(node) &&
    (Element.ref(node) !== undefined ||
      Element.attrs(node).some(
        (child) => Attr.is(child) && /^(?:ref$|on[A-Z]|on:)/u.test(Attr.name(child)),
      ))
  );
}

/** One `name={literal}` attribute's input, or null for any other attribute. */
function literalInput(
  attribute: NormNode,
): NonNullable<PreparedUiCrossingV1["inputs"]>[number] | null {
  if (!Attr.is(attribute)) return null;
  const name = Attr.name(attribute);
  const value: NormNode | undefined = Attr.value(attribute);
  if (value === undefined || value.kind === "BoolLit") return { name, kind: "boolean" };
  if (value.kind === "StrLit") return { name, kind: "string" };
  if (value.kind === "NumLit") return { name, kind: "number" };
  if (value.kind === "NullLit") return { name, kind: "null" };
  return null;
}

/** Literal inputs of an element carrying only `name={literal}` attributes: no spread, ref or content. */
function literalInputs(node: NormNode): PreparedUiCrossingV1["inputs"] {
  if (!Element.is(node) || Element.ref(node) !== undefined || Element.contentChildCount(node) !== 0)
    return null;
  const result: NonNullable<PreparedUiCrossingV1["inputs"]>[number][] = [];
  for (const attribute of Element.attrs(node)) {
    const input = literalInput(attribute);
    if (input === null) return null;
    result.push(input);
  }
  return Object.freeze(result.map((row) => Object.freeze(row)));
}

/**
 * Whether `component`'s whole render is the Router tag `element` passing its route content through:
 * a body of one `return`, no attribute or ref, and no child or exactly `(props) => props.children`.
 */
function passesRouterThrough(component: NormNode, element: NormNode): boolean {
  if (!ComponentDecl.is(component) || !Element.is(element)) return false;
  const body = ComponentDecl.body(component);
  if (!Block.is(body) || Block.statementCount(body) !== 1) return false;
  const statement = Block.statement(body, 0);
  if (!Return.is(statement) || Return.value(statement) !== element) return false;
  if (Element.attrCount(element) !== 0 || Element.ref(element) !== undefined) return false;
  if (Element.contentChildCount(element) === 0) return true;
  const child = Element.contentChild(element, 0);
  if (Element.contentChildCount(element) !== 1 || !Arrow.is(child)) return false;
  const props = soleParamName(Arrow.params(child));
  const result: NormNode = Arrow.body(child);
  if (props === undefined || !Member.is(result) || Member.name(result) !== "children") return false;
  const object: NormNode = Member.object(result);
  return Ident.is(object) && Ident.name(object) === props;
}

/**
 * The `createRouter` options a levelled document keeps: its server rebuilds each Router from the
 * route tree with only `base` (`client-compiler` `ui-render.ts`), and `preloadLinks` changes no
 * match or render.
 */
const LEVELLED_ROUTER_OPTIONS: ReadonlySet<string> = new Set(["routes", "base", "preloadLinks"]);

/** Whether `call` is `createRouter({ … })` naming only `LEVELLED_ROUTER_OPTIONS`. */
function keepsLevelledRouterOptions(call: NormNode | undefined): boolean {
  if (call === undefined || !Call.is(call) || Call.argCount(call) !== 1) return false;
  const options = Call.arg(call, 0);
  return (
    ObjectLit.is(options) &&
    ObjectLit.properties(options).every(
      (property) => Prop.is(property) && LEVELLED_ROUTER_OPTIONS.has(Prop.key(property)),
    )
  );
}

/** The name of a single named parameter (`row => …`), or undefined for any other list. */
function soleParamName(params: NormNode): string | undefined {
  if (!ParamList.is(params) || ParamList.paramCount(params) !== 1) return undefined;
  const param = ParamList.param(params, 0);
  // A PatternParam (`({ id }) => …`) binds no row name, so it is refused here.
  return Param.is(param) ? Param.name(param) : undefined;
}

function rowKeyPath(node: NormNode, parameter: string): readonly string[] | null {
  const path: string[] = [];
  let at = node;
  while (Member.is(at)) {
    path.unshift(Member.name(at));
    at = Member.object(at);
  }
  return Ident.is(at) && Ident.name(at) === parameter && path.length > 0
    ? Object.freeze(path)
    : null;
}

/** Exact `For keyed={row => row.id}` plus `<Child item={row()}/>` proof. */
function keyedForCrossing(
  root: NormNode,
  path: AuthoredSiteRosterRow["occurrencePath"],
  child: NormNode,
): Pick<PreparedUiCrossingV1, "inputs" | "key" | "entityKey"> | null {
  let node = root;
  let forNode: NormNode | undefined;
  let rowArrow: NormNode | undefined;
  let dynamicCount = 0;
  for (let index = 0; index < path.length; index += 1) {
    const step = path[index]!;
    if (DYNAMIC_OCCURRENCE_PARENT_KINDS.has(step.parentKind)) {
      dynamicCount += 1;
      if (
        step.parentKind === "Arrow" &&
        index > 0 &&
        path[index - 1]?.parentKind === "Element" &&
        node.kind === "Arrow"
      ) {
        const parentPath = path.slice(0, index - 1);
        let parent = root;
        for (const previous of parentPath) parent = childAt(parent, previous.index);
        if (
          Element.is(parent) &&
          Element.tag(parent) === "For" &&
          path[index - 1]?.role === "content"
        ) {
          forNode = parent;
          rowArrow = node;
        }
      }
    }
    node = childAt(node, step.index);
  }
  if (dynamicCount !== 1 || forNode === undefined || rowArrow === undefined || node !== child)
    return null;
  if (!Arrow.is(rowArrow) || !Element.is(forNode) || !Element.is(child)) return null;
  const rowName = soleParamName(Arrow.params(rowArrow));
  if (rowName === undefined) return null;
  const keyedAttr = Element.attrs(forNode).find(
    (item) => Attr.is(item) && Attr.name(item) === "keyed",
  );
  const keyed = keyedAttr !== undefined && Attr.is(keyedAttr) ? Attr.value(keyedAttr) : undefined;
  if (keyed === undefined || !Arrow.is(keyed)) return null;
  const keyName = soleParamName(Arrow.params(keyed));
  if (keyName === undefined) return null;
  const keyPath = rowKeyPath(Arrow.body(keyed), keyName);
  if (keyPath === null) return null;
  if (Element.ref(child) !== undefined || Element.contentChildCount(child) !== 0) return null;
  const inputs: NonNullable<PreparedUiCrossingV1["inputs"]>[number][] = [];
  let rowInput: string | undefined;
  for (const attr of Element.attrs(child)) {
    if (!Attr.is(attr)) return null;
    const name = Attr.name(attr);
    const value = Attr.value(attr);
    // A CollectionDecl cannot match `row()` (it has two arguments), so `Call.is` suffices.
    const callee =
      Call.is(value) && Call.argCount(value) === 0 && Call.typeArgCount(value) === 0
        ? Call.callee(value)
        : undefined;
    if (callee !== undefined && Ident.is(callee) && Ident.name(callee) === rowName) {
      if (rowInput !== undefined) return null;
      rowInput = name;
      inputs.push({ name, kind: "native-data" });
    } else {
      const scalar = literalInput(attr);
      if (scalar === null) return null;
      inputs.push(scalar);
    }
  }
  if (rowInput === undefined) return null;
  return Object.freeze({
    inputs: Object.freeze(inputs),
    key: "entity" as const,
    entityKey: Object.freeze({ input: rowInput, path: keyPath }),
  });
}

/**
 * The components each component's emitted code reaches by value, other than by a tag crossing.
 *
 * The client compile lane names a project component by its slot wherever a declaration reads it
 * (`{ icon: Dot }`, `const Icon = Dot`, `Row(props)`), and reads a module scope as one record
 * wherever a declaration reads one of its names; a module scope in turn names what its own
 * statements read. The browser closure of a declaration is everything reached that way. This
 * returns that closure per component: the components it names, and those named by each module
 * scope it reads, directly or through other scopes.
 *
 * Nodes are components and one scope per module. A value use inside a component belongs to the
 * innermost component around it; every other use belongs to its module's scope. A use of a
 * module-level binding names a component, or else reads the scope that declares it: the module's
 * own for a local, the imported module's for an import that does not name a component under its
 * own name (`export const Icon = Dot`). A module statement that binds no name and names a
 * component (`Tabs.List = TabsList`) is read by every declaration that names the component.
 *
 * Reading a scope the compile lane does not read only places more components on the client. A
 * read missed here leaves a component server-owned that browser code names, which composition
 * refuses (KST_UI_PLAN_INVALID `browser-closure.server-slot`).
 */
function componentValueReach<C extends object>(
  view: NativeFactsViewV1,
  paths: readonly string[],
  candidateAt: ReadonlyMap<string, C>,
  filePageModules: readonly string[],
  /** Receives each component some reference names. */
  named: Set<C>,
): ReadonlyMap<C, ReadonlySet<C>> {
  /** A component, or a module path standing for that module's scope. */
  type Reader = C | string;
  const edges = new Map<Reader, Set<Reader>>();
  const extending = new Map<C, Set<string>>();
  const link = (from: Reader, to: Reader): void => {
    if (from === to) return;
    const targets = edges.get(from);
    if (targets === undefined) edges.set(from, new Set([to]));
    else targets.add(to);
  };
  const statementIndexes = new Map<string, ReadonlyMap<string, number>>();
  const statementOf = (path: string, name: string): number | undefined => {
    let index = statementIndexes.get(path);
    if (index === undefined) {
      const names = new Map<string, number>();
      const module = view.moduleAt(path);
      if (module !== undefined)
        moduleStatements(module).forEach((statement, at) => {
          for (const local of declarationLocalNames(statement)) names.set(local, at);
        });
      statementIndexes.set(path, (index = names));
    }
    return index.get(name);
  };
  /** The component a resolved value names, if it names one. */
  const componentOf = (target: NativeTargetV1): C | undefined => {
    if (target.kind === "site")
      return candidateAt.get(`${target.path}\0${target.occurrence.join(".")}`);
    if (target.kind !== "decl") return undefined;
    const statement = statementOf(target.key.modulePath, target.key.localName);
    return statement === undefined
      ? undefined
      : candidateAt.get(`${target.key.modulePath}\0${[statement, ...target.within].join(".")}`);
  };
  for (const path of paths) {
    const module = view.moduleAt(path);
    if (module === undefined) continue;
    const statements = moduleStatements(module);
    /** The project module each value import binding of this module reads, and its imported name. */
    const imports = new Map<string, { readonly target: string; readonly imported: string }>();
    /** Value bindings of the generated page manifest. */
    const manifestBindings = new Set<string>();
    for (const statement of statements) {
      if (
        ImportDecl.is(statement) &&
        statement.exported !== true &&
        !ImportDecl.typeOnly(statement) &&
        ImportDecl.target(statement) === FILE_ROUTE_MANIFEST_SPECIFIER
      ) {
        for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
          if (ImportDecl.bindingMode(statement, index) === "value")
            manifestBindings.add(ImportDecl.bindingLocal(statement, index));
        }
      }
      if (
        !ImportDecl.is(statement) ||
        statement.exported === true ||
        ImportDecl.typeOnly(statement) ||
        ImportDecl.targetKind(statement) !== "project"
      )
        continue;
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        if (ImportDecl.bindingMode(statement, index) !== "value") continue;
        imports.set(ImportDecl.bindingLocal(statement, index), {
          target: ImportDecl.target(statement),
          imported: ImportDecl.bindingImported(statement, index),
        });
      }
    }
    for (const reference of view.references(path)) {
      const component = componentOf(reference.value);
      const binding = reference.binding;
      const moduleBinding = binding !== null && binding.owner.length === 0;
      if (component === undefined && !moduleBinding) continue;
      let reader: Reader = path;
      let prefix = "";
      for (const step of reference.occurrence) {
        prefix = prefix === "" ? String(step) : `${prefix}.${step}`;
        reader = candidateAt.get(`${path}\0${prefix}`) ?? reader;
      }
      if (component !== undefined) {
        named.add(component);
        link(reader, component);
        const statement = statements[reference.occurrence[0]!];
        if (
          reader === path &&
          statement !== undefined &&
          declarationLocalNames(statement).length === 0
        ) {
          const scopes = extending.get(component);
          if (scopes === undefined) extending.set(component, new Set([path]));
          else scopes.add(path);
        }
      }
      if (!moduleBinding) continue;
      if (binding.kind === "import" && manifestBindings.has(reference.name)) {
        for (const page of filePageModules) {
          const target = view.exportTarget(page, "default");
          const pageComponent = target === undefined ? undefined : componentOf(target);
          if (pageComponent !== undefined) link(reader, pageComponent);
        }
      } else if (binding.kind === "import") {
        const row = imports.get(reference.name);
        // A component imported under its own name is read by its slot alone.
        if (
          row !== undefined &&
          !(
            component !== undefined &&
            reference.value.kind === "decl" &&
            reference.value.within.length === 0 &&
            reference.value.key.localName === row.imported
          )
        ) {
          link(reader, row.target);
        }
      } else {
        const statement = statementOf(path, reference.name);
        if (statement === undefined || !candidateAt.has(`${path}\0${statement}`))
          link(reader, path);
      }
    }
  }
  for (const [reader, targets] of edges) {
    for (const target of [...targets]) {
      if (typeof target === "string") continue;
      for (const scope of extending.get(target) ?? []) if (scope !== reader) targets.add(scope);
    }
  }
  const reach = new Map<C, ReadonlySet<C>>();
  for (const [reader, targets] of edges) {
    if (typeof reader === "string") continue;
    const components = new Set<C>();
    const scopes = new Set<string>();
    const pending = [...targets];
    while (pending.length > 0) {
      const target = pending.pop()!;
      if (typeof target !== "string") {
        if (target !== reader) components.add(target);
      } else if (!scopes.has(target)) {
        scopes.add(target);
        for (const next of edges.get(target) ?? []) pending.push(next);
      }
    }
    if (components.size > 0) reach.set(reader, components);
  }
  return reach;
}

/**
 * Derive from the project's NF and its native-fact view, never a caller-supplied fact list.
 * This chooses ownership and preserves uncertain lexical relationships by coarsening.
 * Actual runtime occurrences, native slot channels and emitted module references are
 * supplied and checked by the subsequent compiler/admission step.
 */
export function prepareUiPlacementV1(
  project: NormProject,
  options: UiPlacementPreparationOptionsV1 = {},
): PreparedUiPlacementV1 {
  const rows = options.rows ?? deriveAuthenticatedAuthoredSiteRows(project);
  // The complete rows bind the roster; placement reads those of compiled modules.
  const omitted = options.omittedPaths;
  const placedRows =
    omitted === undefined || omitted.size === 0
      ? rows
      : rows.filter((row) => !omitted.has(pathOf(row.ref)));
  const view =
    options.view ??
    nativeFactsViewV1({
      files: project.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
    });
  for (const file of project.files) {
    if (view.moduleAt(file.path)?.id !== file.nf.id) {
      throw new TypeError(`native fact view does not read the current NF of ${file.path}`);
    }
  }
  const normalizedFiles = new Map(project.files.map((file) => [file.path, file.nf]));
  const analyzer = createUiRenderAnalyzerV1({
    view,
    ...(options.observeModuleWalk === undefined ? {} : { onModuleWalk: options.observeModuleWalk }),
  });
  const retained =
    options.previous === undefined ? undefined : uiPlacementOriginV1(options.previous).analyses;
  const current = (path: string): string | null => view.moduleAt(path)?.id ?? null;
  const analyses = new Map<string, UiPlacementAnalysisV1>();
  type Candidate = {
    declaration: AuthoredDeclarationRef;
    site: AuthoredSiteRef;
    evidence: readonly UiRenderEvidence[];
    client: boolean;
    browserOnly: boolean;
    reasons: Set<PreparedUiDeclarationV1["reasons"][number]>;
    /** The component's declaration node. */
    node: NormNode;
  };
  const candidates = new Map<string, Candidate>();
  /** Each component by its module and occurrence (`path\0a.b.c`). */
  const candidateAt = new Map<string, Candidate>();
  for (const row of placedRows) {
    if (row.kind !== "declaration" || row.nfKind !== "ComponentDecl") continue;
    const declaration = row.declarations[0];
    if (declaration === undefined)
      throw new AuthoredSiteRosterDerivationError("UI component has no declaration identity");
    const component = nodeOf(normalizedFiles, row);
    if (!ComponentDecl.is(component))
      throw new AuthoredSiteRosterDerivationError("UI component is not a component declaration");
    const prior = retained?.get(declarationKey(declaration));
    const analysis =
      prior !== undefined && [...prior.modules].every(([path, id]) => current(path) === id)
        ? prior
        : (() => {
            const path = pathOf(row.ref);
            options.observeAnalysis?.(path);
            const fresh = analyzer.analyze({
              path,
              occurrence: row.occurrencePath.map((step) => step.index),
            });
            return Object.freeze({
              evidence: fresh.evidence,
              modules: new Map(fresh.visitedPaths.map((visited) => [visited, current(visited)])),
            });
          })();
    analyses.set(declarationKey(declaration), analysis);
    const evidence = analysis.evidence;
    const browserOnly = evidence.some(
      (item) => item.reason === "browser-global" && item.execution === "established",
    );
    const client = evidence.some(
      (item) =>
        item.reason === "browser-global" ||
        item.reason === "client-state" ||
        item.reason === "context" ||
        item.reason === "opaque-call",
    );
    const candidate: Candidate = {
      declaration,
      site: row.ref,
      evidence,
      client,
      browserOnly,
      reasons: new Set(),
      node: component,
    };
    candidates.set(declarationKey(declaration), candidate);
    candidateAt.set(
      `${pathOf(row.ref)}\0${row.occurrencePath.map((step) => step.index).join(".")}`,
      candidate,
    );
  }
  const routers = new Map<string, ReadonlyMap<number, string>>();
  const routersAt = (path: string): ReadonlyMap<number, string> => {
    let value = routers.get(path);
    if (value === undefined) routers.set(path, (value = uiRouterDeclarationsV1(view, path)));
    return value;
  };
  /** The statement index of the Router declaration `head` renders, or undefined. */
  const routerOf = (
    head: Extract<AuthoredSiteRosterRow, { readonly kind: "element" }>["head"],
  ): number | undefined => {
    if (head.kind !== "component" || head.members !== undefined || head.binding.scope !== "module")
      return undefined;
    for (const [statement, name] of routersAt(head.binding.modulePath))
      if (name === head.binding.localName) return statement;
    return undefined;
  };
  /** Whether the Router declared at `statement` of `path` passes only levelled options. */
  const keepsOptions = (path: string, statement: number): boolean => {
    const call = view.calls(path).find((row) => {
      const native = row.native;
      return (
        row.occurrence[0] === statement &&
        native?.kind === "native" &&
        native.package === "@solidjs/router" &&
        native.export === "createRouter"
      );
    });
    let node = call === undefined ? undefined : view.moduleAt(path);
    for (const step of call?.occurrence ?? []) node = node && childAt(node, step);
    return keepsLevelledRouterOptions(node);
  };
  /** Each render of an authored Router: its component, or null for chrome or module-scope JSX. */
  const routerRenders: (Candidate | null)[] = [];
  const edges: Array<{ crossing: PreparedUiCrossingV1; parent: Candidate; child: Candidate }> = [];
  for (const row of placedRows) {
    if (row.kind !== "element" || row.ref.container.kind !== "declaration") continue;
    const parent = candidates.get(declarationKey(row.ref.container.declaration));
    if (parent === undefined) continue;
    const node = nodeOf(normalizedFiles, row);
    if (hasEventOrRef(node)) {
      parent.client = true;
      parent.reasons.add("event-or-ref");
    }
    if (row.head.kind !== "component" && row.head.kind !== "lexical") continue;
    // A lexical head is a component value this projection cannot name.
    const child =
      row.head.kind === "component" && row.head.members === undefined
        ? candidates.get(declarationKey(row.head.binding))
        : undefined;
    if (child === undefined) {
      // `<Router>` renders the route levels its table declares.
      const router = routerOf(row.head);
      if (router !== undefined && row.head.kind === "component") {
        routerRenders.push(
          passesRouterThrough(parent.node, node) &&
            keepsOptions(row.head.binding.modulePath, router)
            ? parent
            : null,
        );
        continue;
      }
      parent.client = true;
      parent.reasons.add("unresolved-component");
      continue;
    }
    // A static source token inside a callback/repetition is not an instance key.
    // Until the native compiler supplies that key, retain this browser subtree
    // under its native parent instead of assigning a single-instance slot.
    const dynamicOccurrence = row.occurrencePath.some((step) =>
      DYNAMIC_OCCURRENCE_PARENT_KINDS.has(step.parentKind),
    );
    const keyed = dynamicOccurrence
      ? keyedForCrossing(normalizedFiles.get(pathOf(row.ref))!, row.occurrencePath, node)
      : null;
    const inputs = dynamicOccurrence ? (keyed?.inputs ?? null) : literalInputs(node);
    edges.push({
      crossing: Object.freeze({
        site: row.ref,
        parent: parent.declaration,
        child: child.declaration,
        inputs,
        key: keyed?.key ?? "single",
        ...(keyed?.entityKey === undefined ? {} : { entityKey: keyed.entityKey }),
      }),
      parent,
      child,
    });
  }
  // JSX outside every component (a module-scope helper, a data array's cell callback) has no
  // declaration to own a crossing: a component it names gets no slot, and an event or ref on it has
  // no hydrating owner. A component whose analysis read that module may render it, so it hydrates.
  // A value of any other module reaches a render only from an ancestor that read it, and a client
  // ancestor hydrates its whole subtree.
  const unowned = new Map<string, Set<"event-or-ref" | "unresolved-component">>();
  for (const row of placedRows) {
    if (row.kind !== "element" || row.ref.container.kind !== "module") continue;
    const reasons = unowned.get(row.ref.container.modulePath) ?? new Set();
    if (hasEventOrRef(nodeOf(normalizedFiles, row))) reasons.add("event-or-ref");
    if (routerOf(row.head) !== undefined) routerRenders.push(null);
    if (row.head.kind === "component" || row.head.kind === "lexical")
      reasons.add("unresolved-component");
    if (reasons.size > 0) unowned.set(row.ref.container.modulePath, reasons);
  }
  if (unowned.size > 0) {
    for (const candidate of candidates.values()) {
      for (const path of analyses.get(declarationKey(candidate.declaration))!.modules.keys()) {
        for (const reason of unowned.get(path) ?? []) {
          candidate.client = true;
          candidate.reasons.add(reason);
        }
      }
    }
  }
  const named = new Set<Candidate>();
  const valueReach = componentValueReach(
    view,
    project.files.flatMap((file) => (omitted?.has(file.path) === true ? [] : [file.path])),
    candidateAt,
    options.filePageModules ?? [],
    named,
  );
  // Coarsening only changes server candidates into hydrated subtrees, never the reverse.
  // Context consumers retain their complete connected provider scope. A finer proof can
  // later reduce this scope; a guessed serialization bridge cannot.
  const context = new Set(
    [...candidates.values()].filter((candidate) =>
      candidate.evidence.some((item) => item.reason === "context"),
    ),
  );
  const containsClient = new Set([...candidates.values()].filter((candidate) => candidate.client));
  const incoming = new Map<Candidate, number>();
  for (const { child } of edges) incoming.set(child, (incoming.get(child) ?? 0) + 1);
  let reachableChanged = true;
  while (reachableChanged) {
    reachableChanged = false;
    for (const { parent, child } of edges)
      if (containsClient.has(child) && !containsClient.has(parent)) {
        containsClient.add(parent);
        reachableChanged = true;
      }
  }
  // A declaration-local token does not distinguish repeated enclosing owners.
  // Hydrate that owner's complete subtree until an instance-key supplier exists.
  for (const candidate of containsClient)
    if ((incoming.get(candidate) ?? 0) > 1) {
      candidate.client = true;
      candidate.reasons.add("repeated-owner");
    }
  let changed = true;
  while (changed) {
    changed = false;
    for (const { parent, child, crossing } of edges) {
      if (context.has(parent) || context.has(child)) {
        for (const candidate of [parent, child]) {
          if (!context.has(candidate)) {
            context.add(candidate);
            changed = true;
          }
          if (!candidate.client) {
            candidate.client = true;
            changed = true;
          }
          candidate.reasons.add("context-scope");
        }
      }
      if (
        crossing.inputs === null &&
        (parent.client || child.client || containsClient.has(child))
      ) {
        for (const candidate of [parent, child]) {
          if (!candidate.client) {
            candidate.client = true;
            changed = true;
          }
          candidate.reasons.add("shared-input");
        }
      }
      if (parent.client && !child.client) {
        child.client = true;
        child.reasons.add("client-parent");
        changed = true;
      }
    }
    // Tag crossings settle first, so a child a client parent names by tag reports `client-parent`.
    if (changed) continue;
    // A client declaration's browser code names every component it reads as a value, so each one
    // is delivered and hydrates with it, like a child it names by tag.
    for (const [reader, components] of valueReach) {
      if (!reader.client) continue;
      for (const component of components) {
        if (component.client) continue;
        component.client = true;
        component.reasons.add("client-value");
        changed = true;
      }
    }
  }
  const elements = new Map(
    placedRows.filter((row) => row.kind === "element").map((row) => [siteKey(row.ref), row]),
  );
  const authoredRegions: Array<{
    readonly site: AuthoredSiteRef;
    readonly kind: "Loading" | "Reveal" | "Errored";
  }> = [];
  for (const row of elements.values()) {
    if (
      row.head.kind === "control-flow" &&
      (row.head.binding === "Loading" ||
        row.head.binding === "Reveal" ||
        row.head.binding === "Errored")
    ) {
      authoredRegions.push(Object.freeze({ site: row.ref, kind: row.head.binding }));
    }
  }
  const revealCandidates: AuthoredSiteRef[] = [];
  for (const { crossing } of edges) {
    const row = elements.get(siteKey(crossing.site))!;
    // No source ancestry claim substitutes for a compiler runtime key. Reject dynamic or
    // callback candidates here; exact occurrence admission remains the next phase's job.
    if (row.occurrencePath.some((step) => DYNAMIC_OCCURRENCE_PARENT_KINDS.has(step.parentKind)))
      continue;
    if (row.syntacticParent === null) continue;
    let ancestor = elements.get(siteKey(row.syntacticParent));
    if (ancestor?.head.kind !== "intrinsic" && ancestor?.head.kind !== "fragment") continue;
    let authoredGrouping = false;
    while (ancestor !== undefined) {
      if (
        ancestor.head.kind === "control-flow" &&
        (ancestor.head.binding === "Loading" || ancestor.head.binding === "Reveal")
      )
        authoredGrouping = true;
      ancestor =
        ancestor.syntacticParent === null
          ? undefined
          : elements.get(siteKey(ancestor.syntacticParent));
    }
    if (!authoredGrouping) revealCandidates.push(row.ref);
  }
  const projection: PreparedUiPlacementV1 = Object.freeze({
    revision: 1,
    declarations: Object.freeze(
      [...candidates.values()]
        .sort((a, b) =>
          canonicalBytewiseCompare(declarationKey(a.declaration), declarationKey(b.declaration)),
        )
        .map((candidate) =>
          Object.freeze({
            declaration: candidate.declaration,
            site: candidate.site,
            placement: candidate.client ? ("client" as const) : ("server" as const),
            initial: candidate.browserOnly ? ("client-only" as const) : ("ssr" as const),
            evidence: candidate.evidence,
            reasons: Object.freeze([...candidate.reasons].sort(canonicalBytewiseCompare)),
          }),
        ),
    ),
    crossings: Object.freeze(edges.map((edge) => edge.crossing)),
    revealCandidates: Object.freeze(revealCandidates),
    authoredRegions: Object.freeze(authoredRegions),
    router:
      routerRenders.length === 0
        ? null
        : Object.freeze({
            passThrough:
              routerRenders.length === 1 &&
              routerRenders[0] !== null &&
              !named.has(routerRenders[0]) &&
              !edges.some((edge) => edge.child === routerRenders[0])
                ? routerRenders[0].declaration
                : null,
          }),
  });
  ORIGINS.set(projection, Object.freeze({ rows, analyses }));
  return projection;
}

/**
 * The same preparation with every server component coarsened to client (`client-route`): one
 * hydrated whole-page root. Sealing applies it when a route body must hydrate outside a
 * levelled chain (`routeHydratedPlacementV1`); it keeps the preparation origin.
 */
export function clientRoutePlacementV1(projection: PreparedUiPlacementV1): PreparedUiPlacementV1 {
  const origin = uiPlacementOriginV1(projection);
  const coarsened: PreparedUiPlacementV1 = Object.freeze({
    ...projection,
    declarations: Object.freeze(
      projection.declarations.map((row) =>
        row.placement === "client"
          ? row
          : Object.freeze({
              ...row,
              placement: "client" as const,
              reasons: Object.freeze(
                [...row.reasons, "client-route" as const].sort(canonicalBytewiseCompare),
              ),
            }),
      ),
    ),
  });
  ORIGINS.set(coarsened, origin);
  return coarsened;
}
