/**
 * `rename`: renames one binding at every proven site the
 * project reference analysis (`projectReferencesV1`) lists, as atom changes of the basis NF.
 * The splice rewrites the enclosing unit of each changed node; a changed module the splice cannot
 * take is printed whole.
 *
 * A refactor is its batch's only operation, so every module is still its basis when the
 * rename runs, and basis occurrences are the result's occurrences: an atom change moves no node.
 *
 * The declaration form renames a module declaration, a component, a collection declaration bound
 * by a `const`, or a declaration of a component's body. The parameter form renames a parameter of
 * a module-scope function or component. The prop form renames a component's prop: its props-type
 * member, its reads in the component and the attribute at every JSX use.
 */
import {
  bindingNames,
  declaredTypeParamNamesForChild,
  HTTP_METHOD_EXPORT_NAMES,
  isBindingNameAtom,
  isComponentDeclarationNameV1,
  nodeAtPath,
  scopeChainAtV1,
  TYPE_KEYWORDS,
  withDeclarationNameV1,
  type NormNode,
} from "@karst/nf-core";
import {
  Attr,
  Block,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  ComputedName,
  Element,
  ExprStmt,
  FuncDecl,
  FuncOverload,
  FunctionLike,
  GetterSig,
  Ident,
  ImportDecl,
  ImportType,
  InlineServerCallableDecl,
  InterfaceDecl,
  Member,
  MethodSig,
  Module,
  NamespaceImportDecl,
  Param,
  ParamList,
  PatternParam,
  PatternProp,
  PropertySig,
  PropRead,
  SetterSig,
  TypeAliasDecl,
  TypeQuery,
  TypeRef,
  VarDecl,
} from "@karst/nf-core/nodes";

import { DEFAULT_CLIENT_ENTRY_MODULE, selectClientEntryV1 } from "../client-entry";
import { handlerValueRefusal } from "../handler-value";
import { NormalizeError } from "../proto";
import { OperandLoweringError } from "./lower";
import { collectionDeclarationCall } from "../decl-shape";
import { isFileRouteModulePathV1 } from "../native-facts-file-routes";
import type { NormFile } from "../project";
import { canonicalImportDeclAtoms, importLocalsOfRoot, isImportNode } from "./imports";
import {
  nfProjectFilesV1,
  projectReferencesV1,
  type NfProjectFilesV1,
  type NfBindingRefV1,
  type NfProjectReferencesV1,
  type NfReferenceNamespaceV1,
  type NfReferenceSiteV1,
} from "./project-references";
import {
  componentAtV1,
  componentPropReadsV1,
  componentUsesV1,
  enclosingTemplateBindersV1,
  isPropNameV1,
  propAttributesV1,
  propMemberPathsV1,
  propsTypeV1,
  RESERVED_PROP_NAMES,
} from "./props";
import {
  refuseApply,
  refuseNf,
  refuseRequest,
  type NfApplicationReasonV1,
  type NfRefusalSiteV1,
} from "./refusal";
import { declaredNames, referenceSites, tagBindingRoot } from "./scope";
import {
  isPrefix,
  replaceAt,
  statementsOf,
  withChildren,
  type Path,
  type Plain,
  type Tracker,
} from "./tree";
import type {
  NfEditedSiteV1,
  NfNodeHandleV1,
  NfOperationResultV1,
  NfOperationsInputV1,
  NfRefactorOperationV1,
} from "./types";
import { track, type WorkingModule } from "./working";

/** What a refactor operation reads and writes of its batch (the executor's `Batch`). */
export interface NfRefactorBatchV1 {
  readonly input: Omit<NfOperationsInputV1, "operations" | "reseal">;
  readonly index: number;
  readonly modules: Map<string, WorkingModule>;
  readonly results: {
    status: NfOperationResultV1["status"];
    units: (Tracker | string)[];
    sites?: NfOperationResultV1["sites"];
  }[];
  /** The node a handle names, refused KST_SOURCE_TARGET_STALE when stale and `ambiguous-node` when repeated. */
  handle(handle: NfNodeHandleV1): { readonly module: WorkingModule; readonly path: Path };
}

type RenameOperation = Extract<NfRefactorOperationV1, { kind: "rename" }>;

/** The binding a rename changes, and the statement its handle names. */
export interface RenameTarget {
  readonly binding: NfBindingRefV1;
  readonly statement: Path;
  /** A module-scope function or component: its normal form depends on the name (`kind-change`). */
  readonly callable: boolean;
  /** A module-scope statement with a named export. */
  readonly exported: boolean;
}

/**
 * Words TypeScript reads as a keyword or literal type, a type operator or `this` where a type
 * reference would stand (nf-core's type reference rule): a type cannot take one, and neither does a
 * value, whose `typeof` reads would read the keyword.
 */
const TYPE_POSITION_WORDS: ReadonlySet<string> = new Set([
  ...TYPE_KEYWORDS,
  "this",
  "true",
  "false",
  "keyof",
  "unique",
  "readonly",
  "infer",
  "typeof",
  "asserts",
]);

/** Names a route-directory module gives meaning to. */
const ROUTE_MODULE_EXPORT_NAMES: ReadonlySet<string> = new Set([
  "route",
  ...HTTP_METHOD_EXPORT_NAMES,
]);

export function applyRenameV1(batch: NfRefactorBatchV1, operation: RenameOperation): void {
  const index = batch.index;
  const request = (field: string, message: string): never =>
    refuseRequest(index, "request-shape", field, message);
  const fail = (
    reason: NfApplicationReasonV1,
    detail: string,
    sites?: readonly NfRefusalSiteV1[],
  ): never => refuseApply(index, "rename", reason, detail, sites);
  for (const field of ["binding", "parameter", "prop"] as const) {
    if (operation[field] !== undefined && typeof operation[field] !== "string")
      request(field, `${field} is a name`);
  }
  if (typeof operation.name !== "string") request("name", "name is the new name");
  const target = operation.target as unknown;
  if (
    typeof target !== "object" ||
    target === null ||
    (target as { kind?: unknown }).kind !== "node"
  ) {
    request("target", "target is the node handle of a declaration statement");
  }
  if (operation.prop !== undefined) {
    if (operation.parameter !== undefined || operation.binding !== undefined)
      request("prop", "prop takes neither parameter nor binding");
    renamePropV1(batch, operation as RenameOperation & { readonly prop: string }, request, fail);
    return;
  }
  if (!isBindingNameAtom(operation.name) || TYPE_POSITION_WORDS.has(operation.name)) {
    refuseRequest(
      index,
      "invalid-identifier",
      "name",
      `${JSON.stringify(operation.name)} is not an identifier that can name a binding`,
    );
  }
  const { module, path } = batch.handle(operation.target);
  const resolved = renameTarget(module, path, operation, request, fail);
  renameBindingV1(batch, module, resolved, operation.name, fail);
}

/**
 * The binding the declaration or parameter form names at the statement `path` of `module`; the
 * reference read resolves its target the same way.
 */
export function renameTarget(
  module: Pick<WorkingModule, "path" | "root">,
  path: Path,
  operation: Pick<RenameOperation, "binding" | "parameter">,
  request: (field: string, message: string) => never,
  fail: (reason: NfApplicationReasonV1, detail: string) => never,
): RenameTarget {
  const root = module.root;
  const node = nodeAtPath(root, path)!;
  const moduleScope = path.length === 1;
  const owner = path.length === 3 ? nodeAtPath(root, path.slice(0, 1)) : undefined;
  const componentLocal =
    owner !== undefined &&
    ComponentDecl.is(owner) &&
    path[1] === ComponentDecl.bodySlot(owner) &&
    Block.is(nodeAtPath(root, path.slice(0, 2))!);
  if (!moduleScope && !componentLocal) {
    fail(
      "target",
      `the target is a ${node.kind}, not a module declaration or a declaration of a component's body`,
    );
  }
  if (isImportNode(node))
    fail("target", "the target is an import; rename the declaration it imports");
  const exported = moduleScope && node.exported === true;
  if (
    operation.parameter === undefined &&
    FuncDecl.is(node) &&
    Module.is(root) &&
    Module.statements(root).some(
      (statement) =>
        FuncOverload.is(statement) && FuncOverload.name(statement) === FuncDecl.name(node),
    )
  ) {
    fail(
      "declaration",
      `${FuncDecl.name(node)} has overload signatures, which rename does not edit; rename them and the function with a source edit`,
    );
  }

  if (operation.parameter !== undefined) {
    if (operation.binding !== undefined && operation.binding !== operation.parameter) {
      request("binding", "parameter names the binding to rename; leave binding out");
    }
    const callable = moduleScope ? callablePath(node, path[0]!) : undefined;
    if (callable === undefined)
      fail(
        "target",
        "parameter names a parameter of a module-scope function or component; the target is neither",
      );
    if (!parameterNames(nodeAtPath(root, callable)!).includes(operation.parameter)) {
      fail("target", `the function has no parameter ${operation.parameter}`);
    }
    return {
      binding: {
        path: module.path,
        scope: callable,
        name: operation.parameter,
        namespace: "value",
      },
      statement: path,
      callable: false,
      exported: false,
    };
  }

  const namespace: NfReferenceNamespaceV1 =
    TypeAliasDecl.is(node) || InterfaceDecl.is(node) ? "type" : "value";
  // An expression statement binds no name.
  const names = ExprStmt.is(node) ? [] : declaredNames(node);
  if (names.length === 0) {
    if (collectionDeclarationCall(node) !== undefined)
      request(
        "target",
        "a bare collection(…) statement binds no name; bind it with a const to rename it",
      );
    fail("target", `the target is a ${node.kind}, which binds no name`);
  }
  if (namespace === "type" && !moduleScope)
    fail("target", "a type declared in a component body cannot be renamed");
  if (operation.binding === undefined && names.length > 1) {
    request(
      "binding",
      `the declaration binds ${names.join(", ")}; name the one to rename with binding`,
    );
  }
  const name = operation.binding ?? names[0]!;
  if (!names.includes(name)) fail("target", `the declaration binds no ${name}`);
  return {
    binding: { path: module.path, scope: moduleScope ? [] : path.slice(0, -1), name, namespace },
    statement: path,
    callable:
      moduleScope &&
      callablePath(node, path[0]!) !== undefined &&
      (!VarDecl.is(node) || names.length === 1),
    exported,
  };
}

/** The path of the function a module statement declares: a function, a component, or a `const` holding one. */
function callablePath(node: Plain, at: number): Path | undefined {
  if (FuncDecl.is(node) || ComponentDecl.is(node) || InlineServerCallableDecl.is(node)) return [at];
  const init = VarDecl.is(node) ? VarDecl.init(node) : undefined;
  return init !== undefined && FunctionLike.is(init) ? [at, VarDecl.slots.init] : undefined;
}

/** The names the parameters of a function or component bind, a destructured parameter's included. */
function parameterNames(callable: Plain): readonly string[] {
  if (ComponentDecl.is(callable)) {
    const params = ComponentDecl.params(callable);
    if (params !== undefined && ComponentPropsParam.is(params))
      return [ComponentPropsParam.local(params)];
    return params !== undefined && ComponentParams.is(params)
      ? Array.from({ length: ComponentParams.bindingCount(params) }, (_, at) =>
          ComponentParams.bindingLocal(params, at),
        )
      : [];
  }
  return FunctionLike.is(callable)
    ? (ParamList.params(FunctionLike.params(callable) as never) as readonly Plain[]).flatMap(
        (param) =>
          Param.is(param)
            ? [Param.name(param)]
            : PatternParam.is(param)
              ? bindingNames(PatternParam.pattern(param) as never)
              : [],
      )
    : [];
}

/**
 * Renames `target.binding` to `next` at every proven `renamed` site, after the rename refusals, and
 * records the result: the target statement and each changed module, with the edited basis sites.
 */
function renameBindingV1(
  batch: NfRefactorBatchV1,
  module: WorkingModule,
  target: RenameTarget,
  next: string,
  fail: (
    reason: NfApplicationReasonV1,
    detail: string,
    sites?: readonly NfRefusalSiteV1[],
  ) => never,
): void {
  const { binding } = target;
  const old = binding.name;
  if (old === next) {
    batch.results.push({
      status: "unchanged",
      units: [track(module, target.statement)],
      sites: [],
    });
    return;
  }
  const files = batch.input.files;
  const project = nfProjectFilesV1(files);
  const fileAt = project.at;
  const lineOf = project.line;
  const crosses = isComponentDeclarationNameV1(old) !== isComponentDeclarationNameV1(next);
  const kindChange = (detail: string): never =>
    refuseNf(
      "kind-change",
      binding.path,
      `renaming ${old} to ${next} ${detail}; keep the first letter's case, or declare the new form`,
      { name: next },
    );
  if (crosses && target.callable) {
    kindChange(
      isComponentDeclarationNameV1(old)
        ? "turns a component into a function"
        : "turns a function into a component",
    );
  }
  const references = projectReferencesV1({ files, target: binding });
  if (references.unproven.length > 0) {
    fail(
      "unproven-reference",
      `${references.unproven.length} site(s) may use ${old} but cannot be proven to; ` +
        "read the references and edit those sites first",
      references.unproven.map((site) => project.site(site.path, site.occurrence, site.reason)),
    );
  }
  const renamed = references.sites.filter((site) => site.renamed);
  if (binding.namespace === "value") {
    // Each module whose module-scope or exported spelling changes: the declaring module of a
    // module-scope binding, and each module that re-exports it (a re-export keeps its name, KST_IMPORT_EXPORT_FORM_UNSUPPORTED).
    const spelled = [
      ...(binding.scope.length === 0 ? [binding.path] : []),
      ...renamed.filter((site) => site.kind === "re-export").map((site) => site.path),
    ];
    const routing = batch.input.routing;
    const reserved = [old, next].find((name) => ROUTE_MODULE_EXPORT_NAMES.has(name));
    for (const path of spelled) {
      if (
        reserved !== undefined &&
        routing !== undefined &&
        isFileRouteModulePathV1(routing, path)
      ) {
        refuseNf(
          "reserved-export",
          path,
          `${path} is a route module, where the export ${reserved} has meaning; choose another name`,
          { name: reserved },
        );
      }
    }
  }
  if (
    crosses &&
    renamed.some(
      (site) =>
        site.kind === "jsx" && !jsxTag(fileAt.get(site.path)!, site.occurrence).includes("."),
    )
  ) {
    kindChange("changes a JSX tag between a component and an intrinsic element");
  }

  // The scope whose binder spelling changes in each module: the binding's own, or the module scope
  // of a module whose import local is the binding's name.
  const scopes = new Map<string, Path>([[binding.path, binding.scope]]);
  for (const site of renamed) {
    if (site.kind !== "import" || site.binding === undefined) continue;
    const statement = nodeAtPath(fileAt.get(site.path)!.nf, site.occurrence)!;
    if (ImportDecl.is(statement) && ImportDecl.bindingLocal(statement, site.binding) === old)
      scopes.set(site.path, []);
  }
  const moduleNames = new Map<string, ReadonlySet<string>>();
  const namesOf = (file: NormFile): ReadonlySet<string> => {
    let names = moduleNames.get(file.path);
    if (names === undefined) moduleNames.set(file.path, (names = moduleNamesV1(file.nf)));
    return names;
  };
  for (const site of renamed) {
    const file = fileAt.get(site.path)!;
    const node = nodeAtPath(file.nf, site.occurrence)!;
    const scope = scopes.get(site.path);
    const moduleLevel = (scope !== undefined && scope.length === 0) || site.kind === "re-export";
    if (moduleLevel && namesOf(file).has(next)) {
      refuseNf(
        "name-collision",
        site.path,
        `${site.path} already binds ${next}; choose another name`,
        { name: next, site: lineOf(site.path, site.occurrence) },
      );
    }
    if (scope === undefined || !isLexicalSite(node)) continue;
    const bound = boundScopeAt(file.nf, site.occurrence, next, binding.namespace, namesOf(file));
    if (bound !== undefined && isPrefix(scope, bound)) {
      refuseNf(
        "name-collision",
        site.path,
        `${next} is already bound where ${old} is used at ${lineOf(site.path, site.occurrence)}; choose another name`,
        { name: next, site: lineOf(site.path, site.occurrence) },
      );
    }
  }
  if (target.exported && binding.namespace === "value") {
    for (const file of files) {
      if (file.path === binding.path) continue;
      const read = referenceSites(file.nf, importLocalsOfRoot(file.nf)).find(
        (site) => site.name === next && site.binder === null && site.namespace === "value",
      );
      if (read !== undefined) {
        refuseNf(
          "capture",
          file.path,
          `${file.path} reads ${next} unbound at ${lineOf(file.path, read.path)}; the import repair would bind it ` +
            `to the renamed export. Choose another name`,
          { name: next, site: lineOf(file.path, read.path) },
        );
      }
    }
  }

  // The edit: each renamed site's atoms, on the basis.
  const edits = new AtomEdits(project);
  for (const site of renamed)
    edits.edit(site.path, site.occurrence, (node) => renamedAtoms(node, site, old, next));
  // Normalization sorts an import's bindings by name; each edited import is sorted once all its
  // bindings are renamed, as a site's binding index counts in basis order.
  for (const site of renamed) {
    if (site.kind === "import" || site.kind === "re-export")
      edits.edit(site.path, site.occurrence, canonicalImportDeclAtoms);
  }
  const finals = files.map((file) => {
    const root = edits.roots.get(file.path);
    return root === undefined ? file : { ...file, nf: root as NormNode };
  });

  if (binding.scope.length === 0 && batch.input.entryPath !== null) {
    const before = clientEntryKey(files, batch.input);
    if (clientEntryKey(finals, batch.input) !== before) {
      refuseNf(
        "reserved-export",
        binding.path,
        `renaming ${old} to ${next} changes which component is the client entry (${before}); choose another name`,
        { name: next },
      );
    }
  }

  // Post-check: the renamed binding has exactly the sites the basis binding had. A read of the new
  // name that the renamed binding would capture shows as a gained site.
  const after = projectReferencesV1({ files: finals, target: { ...binding, name: next } });
  const lost = siteSetDifference(references, after);
  if (lost !== undefined) {
    refuseNf(
      "capture",
      lost.path,
      `after the rename, ${lineOf(lost.path, lost.occurrence)} would ${lost.gained ? "start" : "stop"} using the renamed binding; ` +
        "choose another name",
      { name: next, site: lineOf(lost.path, lost.occurrence) },
    );
  }

  edits.commit(batch, track(module, target.statement), renamed);
}

/** Atom changes on the basis, which move no node: each changed module's edited root. */
class AtomEdits {
  readonly roots = new Map<string, Plain>();
  constructor(private readonly project: NfProjectFilesV1) {}

  /** Gives the node at `occurrence` the atoms `atoms` returns; nothing changes when they are undefined or the node's own. */
  edit(
    path: string,
    occurrence: Path,
    atoms: (node: Plain) => readonly string[] | undefined,
  ): void {
    const root = this.roots.get(path) ?? (this.project.at.get(path)!.nf as Plain);
    const node = nodeAtPath(root, occurrence)!;
    const next = atoms(node);
    if (next !== undefined && next !== node.atoms)
      this.roots.set(
        path,
        replaceAt(root, occurrence, { ...withChildren(node, node.children), atoms: next }),
      );
  }

  /** Writes each edited root to its working module; the result names `unit`, each changed module and the edited `sites`. */
  commit(
    batch: NfRefactorBatchV1,
    unit: Tracker,
    sites: readonly { readonly path: string; readonly occurrence: Path }[],
  ): void {
    for (const [path, root] of this.roots) {
      const working = batch.modules.get(path)!;
      working.root = root;
      working.changed = true;
    }
    const edited: NfEditedSiteV1[] = sites.map((site) =>
      Object.freeze({
        path: site.path,
        occurrence: Object.freeze([...site.occurrence]),
        change: Object.freeze({ kind: "node" as const }),
      }),
    );
    batch.results.push({
      status: "changed",
      units: [unit, ...this.roots.keys()],
      sites: Object.freeze(edited),
    });
  }
}

/**
 * The prop form: renames the prop's props-type member, its reads in the component (a
 * `PropRead` root, a `props.<prop>` `Member`, a `ComponentParams` key whose local stays) and the
 * attribute at every JSX use. Only the root of a read changes: `props.user.name` keeps `name`.
 */
function renamePropV1(
  batch: NfRefactorBatchV1,
  operation: RenameOperation & { readonly prop: string },
  request: (field: string, message: string) => never,
  fail: (
    reason: NfApplicationReasonV1,
    detail: string,
    sites?: readonly NfRefusalSiteV1[],
  ) => never,
): void {
  const { prop: old, name: next } = operation;
  for (const [field, name] of [
    ["prop", old],
    ["name", next],
  ] as const) {
    if (RESERVED_PROP_NAMES.has(name))
      request(field, `${name} is not an ordinary prop: Solid gives it meaning`);
  }
  if (!isPropNameV1(next)) {
    refuseRequest(
      batch.index,
      "invalid-identifier",
      "name",
      `${JSON.stringify(next)} is not an identifier name that can name a prop`,
    );
  }
  const { module, path } = batch.handle(operation.target);
  const project = nfProjectFilesV1(batch.input.files);
  const component = componentAtV1(module.observed!, path, fail);
  const type = propsTypeV1(project, component, fail);
  const root = component.file.nf as Plain;
  const members = type === undefined ? [] : propMemberPathsV1(root, type, old);
  if (members.length === 0) fail("target", `${component.name} has no prop ${old}`);
  if (old === next) {
    batch.results.push({ status: "unchanged", units: [track(module, path)], sites: [] });
    return;
  }
  const own = component.file.path;

  const uses = componentUsesV1(project, component);
  const { reads, whole } = componentPropReadsV1(component);
  const unproven: NfRefusalSiteV1[] = [
    ...uses.other,
    ...whole.map((use) => project.site(own, use.occurrence, "props")),
    ...uses.jsx
      .filter((use) => use.spread)
      .map((use) => project.site(use.path, use.occurrence, "spread")),
  ];
  if (unproven.length > 0) {
    fail(
      "unproven-reference",
      `${component.name} or its props are used other than by JSX tags without a spread and props.<name> reads, ` +
        `so not every use of ${old} can be renamed: ` +
        unproven
          .slice(0, 3)
          .map((site) => `${site.path}:${site.line} (${site.kind})`)
          .join(", "),
      unproven,
    );
  }

  const passes = (
    use: { readonly path: string; readonly occurrence: Path },
    name: string,
  ): readonly number[] =>
    propAttributesV1(nodeAtPath(project.at.get(use.path)!.nf as Plain, use.occurrence)!, name);
  const collision = (where: string): never =>
    refuseNf("name-collision", own, `${component.name} ${where} ${next}; choose another name`, {
      name: next,
    });
  if (type !== undefined && propMemberPathsV1(root, type, next).length > 0)
    collision("already has prop");
  const read = reads.find((entry) => entry.prop === next);
  if (read !== undefined) collision(`at ${project.line(own, read.occurrence)} already reads`);
  const passing = uses.jsx.find((use) => passes(use, next).length > 0);
  if (passing !== undefined) {
    refuseNf(
      "name-collision",
      passing.path,
      `the use of ${component.name} at ${project.line(passing.path, passing.occurrence)} ` +
        `already passes ${next}; choose another name`,
      { name: next, site: project.line(passing.path, passing.occurrence) },
    );
  }
  const renamedReads = reads.filter((entry) => entry.prop === old && entry.kind !== "local");
  for (const entry of renamedReads) {
    if (
      entry.kind === "prop-read" &&
      enclosingTemplateBindersV1(root, entry.occurrence).includes(next)
    ) {
      refuseNf(
        "capture",
        own,
        `${project.line(own, entry.occurrence)} reads ${old} inside a <For> template whose binder is ${next}; ` +
          "choose another name",
        { name: next, site: project.line(own, entry.occurrence) },
      );
    }
  }

  // The edit: atom changes on the basis, which move no node.
  const edits = new AtomEdits(project);
  for (const member of members) edits.edit(own, member, (node) => renamedMemberAtoms(node, next));
  for (const entry of renamedReads) {
    edits.edit(own, entry.occurrence, (node) =>
      entry.kind === "binding" && ComponentParams.is(node)
        ? ComponentParams.withBindingProp(node, entry.index!, next)
        : PropRead.is(node)
          ? PropRead.withRoot(node, next)
          : unexpectedPropSite(node),
    );
  }
  const sites: { readonly path: string; readonly occurrence: Path }[] = [];
  if (renamedReads.length > 0 || type?.inline === true)
    sites.push({ path: own, occurrence: component.statement });
  if (type !== undefined && !type.inline) sites.push({ path: own, occurrence: type.statement });
  for (const use of uses.jsx) {
    const passed = passes(use, old);
    for (const at of passed)
      edits.edit(use.path, [...use.occurrence, Element.slots.attrList, at], (node) => {
        if (!Attr.is(node)) return unexpectedPropSite(node);
        // An `on[A-Z]` name makes the value an event handler, which a literal or JSX never is.
        const refusal = handlerValueRefusal(next, Attr.value(node));
        if (refusal !== null)
          throw new OperandLoweringError(new NormalizeError(refusal.code, refusal.detail));
        return Attr.withName(node, next);
      });
    if (passed.length > 0) sites.push(use);
  }
  edits.commit(batch, track(module, path), sites);
}

/** A site the scope chain resolves: a binder or a reference, not an import statement or a member of an `import()`. */
function isLexicalSite(node: Plain): boolean {
  return !ImportDecl.is(node) && !ImportType.is(node) && !Member.is(node) && !PatternProp.is(node);
}

function jsxTag(file: NormFile, occurrence: Path): string {
  const node = nodeAtPath(file.nf, occurrence)!;
  return Element.is(node) ? Element.tag(node) : "";
}

/** A props-type member's atoms with its name replaced. */
function renamedMemberAtoms(node: Plain, next: string): readonly string[] {
  return PropertySig.is(node)
    ? PropertySig.withName(node, next)
    : MethodSig.is(node)
      ? MethodSig.withName(node, next)
      : GetterSig.is(node)
        ? GetterSig.withName(node, next)
        : SetterSig.is(node)
          ? SetterSig.withName(node, next)
          : unexpectedPropSite(node);
}

function unexpectedPropSite(node: Plain): never {
  throw new Error(`prop rename: a ${node.kind} is not a prop site`);
}

/** `node`'s atoms with the binding's spelling at `site` changed from `old` to `next`; undefined when nothing changes. */
function renamedAtoms(
  node: Plain,
  site: NfReferenceSiteV1,
  old: string,
  next: string,
): readonly string[] | undefined {
  if (ImportDecl.is(node)) {
    // The binding's imported name always changes; its local only when it spells the old name too.
    const binding = site.binding!;
    const imported = ImportDecl.withBindingImported(node, binding, next);
    return ImportDecl.bindingLocal(node, binding) === old
      ? ImportDecl.withBindingLocal(node, binding, next, imported)
      : imported;
  }
  // A destructured key of an awaited `import()`: the local keeps its name.
  if (PatternProp.is(node)) return PatternProp.withKey(node, next);
  if (Member.is(node)) return Member.withName(node, next);
  if (Ident.is(node)) return Ident.withName(node, next);
  if (Param.is(node)) return Param.withName(node, next);
  if (ComponentPropsParam.is(node)) return ComponentPropsParam.withLocal(node, next);
  // The qualifier's first segment names the imported binding (`import("./m").Card`).
  if (ImportType.is(node)) return ImportType.withSegment(node, 0, next);
  if (Element.is(node)) {
    const tag = Element.tag(node);
    return Element.withTag(node, `${next}${tag.slice(tagBindingRoot(tag)!.length)}`);
  }
  // A name-segment node spells the binding as its first segment.
  if (TypeRef.is(node)) return TypeRef.withSegment(node, 0, next);
  if (TypeQuery.is(node)) return TypeQuery.withSegment(node, 0, next);
  if (ComputedName.is(node)) return ComputedName.withSegment(node, 0, next);
  // A directive spells its binding after `use:`.
  if (Attr.is(node)) return Attr.withName(node, `use:${next}`);
  // A prop read names the prop, which the component's parameter local does not change.
  if (PropRead.is(node)) return undefined;
  if (ComponentParams.is(node)) {
    const binding = Array.from(
      { length: ComponentParams.bindingCount(node) },
      (_, index) => index,
    ).find((index) => ComponentParams.bindingLocal(node, index) === old)!;
    return ComponentParams.withBindingLocal(node, binding, next);
  }
  if (site.kind === "declaration" && declaredNames(node)[0] === old) {
    const renamed = withDeclarationNameV1(node, next);
    if (renamed !== undefined) return renamed;
  }
  throw new Error(
    `rename: no ${old} to rename in a ${node.kind} at [${site.occurrence.join(",")}]`,
  );
}

/** The client entry the files select, as `path#statement` or the selection's kind. */
function clientEntryKey(
  files: readonly NormFile[],
  input: Pick<NfOperationsInputV1, "entryPath" | "routing">,
): string {
  const routing = input.routing;
  const candidates =
    routing?.pages === "files"
      ? files.filter((file) => !isFileRouteModulePathV1(routing, file.path))
      : files;
  const statements = new Map(candidates.map((file) => [file.path, statementsOf(file.nf as Plain)]));
  const selection = selectClientEntryV1(
    [...statements].map(([path, list]) => ({ path, statements: list as readonly NormNode[] })),
    input.entryPath ?? DEFAULT_CLIENT_ENTRY_MODULE,
  );
  if (selection.kind === "none") return "none";
  const key = (item: { readonly path: string; readonly declaration: NormNode }) =>
    `${item.path}#${statements.get(item.path)!.indexOf(item.declaration as Plain)}`;
  return selection.kind === "entry"
    ? key(selection.candidate)
    : `${selection.kind}: ${selection.candidates.map(key).join(", ")}`;
}

/**
 * Every name a module binds or exports at its scope, in either namespace: declarations, types,
 * import locals and re-exported names. A new module-scope name among them collides.
 */
function moduleNamesV1(root: Plain): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of statementsOf(root)) {
    if (ImportDecl.is(statement)) {
      for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1)
        names.add(ImportDecl.bindingLocal(statement, at));
    } else if (NamespaceImportDecl.is(statement)) names.add(NamespaceImportDecl.local(statement));
    else for (const name of declaredNames(statement)) names.add(name);
  }
  return names;
}

/**
 * The scope that binds `name` where `path` lies: the occurrence of the node opening it (`[]` for
 * the module scope), or undefined when nothing in the module binds it. A value name resolves along
 * the scope chain; a type name among the type parameters around `path`. A name among the module's
 * `moduleNames` counts as bound at the module scope in either namespace.
 */
function boundScopeAt(
  root: Plain,
  path: Path,
  name: string,
  namespace: NfReferenceNamespaceV1,
  moduleNames: ReadonlySet<string>,
): Path | undefined {
  if (namespace === "value") {
    const bound = scopeChainAtV1(root as never, path).lookup(name);
    if (bound !== undefined) return bound.scope;
  } else {
    for (let depth = path.length - 1; depth >= 0; depth -= 1) {
      if (
        declaredTypeParamNamesForChild(
          nodeAtPath(root, path.slice(0, depth)) as never,
          path[depth]!,
        ).includes(name)
      )
        return path.slice(0, depth);
    }
  }
  return moduleNames.has(name) ? [] : undefined;
}

/**
 * The first difference between two analyses of one binding, before and after an edit that moves
 * no node: a site only one of them lists (`gained` when only `after` does), or an unproven site
 * `after` gained. Undefined when they list the same sites. Sites of one import statement compare
 * by count, as sorting its renamed bindings moves their indexes.
 */
function siteSetDifference(
  before: NfProjectReferencesV1,
  after: NfProjectReferencesV1,
): { readonly path: string; readonly occurrence: Path; readonly gained: boolean } | undefined {
  const key = (site: NfReferenceSiteV1) =>
    `${site.path}\0${site.occurrence.join(".")}\0${site.kind}\0${site.prop === true ? "prop" : ""}`;
  const count = (sites: readonly NfReferenceSiteV1[]) => {
    const counts = new Map<string, number>();
    for (const site of sites) counts.set(key(site), (counts.get(key(site)) ?? 0) + 1);
    return counts;
  };
  const was = count(before.sites);
  const is = count(after.sites);
  const gained =
    after.sites.find((site) => (is.get(key(site)) ?? 0) > (was.get(key(site)) ?? 0)) ??
    after.unproven[0];
  if (gained !== undefined)
    return { path: gained.path, occurrence: gained.occurrence, gained: true };
  const lost = before.sites.find((site) => (was.get(key(site)) ?? 0) > (is.get(key(site)) ?? 0));
  return lost === undefined
    ? undefined
    : { path: lost.path, occurrence: lost.occurrence, gained: false };
}
