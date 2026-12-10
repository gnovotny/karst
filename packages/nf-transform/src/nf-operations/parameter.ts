/**
 * `parameter.add` and `parameter.remove`: one parameter of a
 * module-scope function, and its argument at every call, across the project. The uses come from the
 * project reference analysis (`projectReferencesV1`) on the batch's basis, which is the observed
 * revision. Each edit is an NF transformation; the splice rewrites each enclosing unit.
 *
 * A component target takes the component form: the parameter is a prop. `add` adds a member to
 * the props type and, with `value`, the attribute at every JSX use; `remove` removes the member, a
 * destructured binding of it and the attribute at every JSX use.
 */
import {
  childAt,
  childCount,
  EXPR_KINDS,
  forEachRuntimeChild,
  IrError,
  isBindingNameAtom,
  nodeAtPath,
  isThisParam,
  paramListBindingNames,
  validateNode,
} from "@karst/nf-core";
import {
  Arrow,
  Attr,
  Block,
  Call,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  Element,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  Ident,
  ImportDecl,
  ObjectType,
  Param,
  ParamList,
  PatternParam,
  PropertySig,
  TemplateLit,
  TypeAliasDecl,
  TypeAnn,
  Unary,
  VarDecl,
} from "@karst/nf-core/nodes";

import type { NormFile } from "../project";
import { refuseRemovedComments } from "./comments";
import { importLocalsOf } from "./imports";
import type { OperandForm, Slot } from "./lower";
import {
  nfProjectFilesV1,
  nfSiteLineV1,
  projectReferencesV1,
  type NfProjectFilesV1,
  type NfReferenceSiteV1,
} from "./project-references";
import {
  componentAtV1,
  componentPropReadsV1,
  componentUsesV1,
  isPropNameV1,
  propAttributesV1,
  propMemberPathsV1,
  propsTypeV1,
  RESERVED_PROP_NAMES,
  type NfComponentJsxUseV1,
  type NfComponentUsesV1,
  type NfComponentV1,
  type NfPropsFailV1,
  type NfPropsTypeV1,
  type NfPropsWholeUseV1,
} from "./props";
import {
  NfOperationRefusal,
  refuseApply,
  refuseNf,
  refuseRequest,
  type NfRefusalSiteV1,
} from "./refusal";
import { isKnownGlobal, namesBoundWithin, referenceSites, type ReferenceSite } from "./scope";
import {
  isPrefix,
  issue,
  replaceAt,
  samePath,
  statementsOf,
  type Path,
  type Plain,
  type Tracker,
} from "./tree";
import type {
  NfEditedSiteV1,
  NfNodeHandleV1,
  NfOperandV1,
  NfOperationResultV1,
  NfParameterPlacementV1,
  NfRefactorOperationV1,
} from "./types";
import { track, type WorkingModule } from "./working";

type ParameterOperation = Extract<
  NfRefactorOperationV1,
  { kind: "parameter.add" | "parameter.remove" }
>;
type ParameterAdd = Extract<ParameterOperation, { kind: "parameter.add" }>;
type ParameterRemove = Extract<ParameterOperation, { kind: "parameter.remove" }>;

/** The members of the executor's batch these operations use. */
export interface NfParameterBatchV1 {
  readonly index: number;
  kind(): string;
  readonly input: { readonly files: readonly NormFile[] };
  readonly modules: ReadonlyMap<string, WorkingModule>;
  readonly results: {
    status: NfOperationResultV1["status"];
    units: (Tracker | string)[];
    sites?: NfOperationResultV1["sites"];
  }[];
  handle(handle: NfNodeHandleV1): { readonly module: WorkingModule; readonly path: Path };
  operand(
    module: WorkingModule,
    slot: Slot,
    form: OperandForm | "declaration",
    source: NfOperandV1,
  ): readonly Plain[];
  insert(module: WorkingModule, parent: Path, index: number, nodes: readonly Plain[]): Tracker[];
  replace(module: WorkingModule, path: Path, node: Plain): Tracker;
  remove(module: WorkingModule, path: Path): void;
}

/** A module-scope function target: its statement, the function node and its parameter list. */
interface NfFunctionTargetV1 {
  readonly module: WorkingModule;
  /** The declaring module's basis file. */
  readonly file: NormFile;
  /** The module statement: a `FuncDecl`, or the `VarDecl` whose initializer is the function. */
  readonly statement: Path;
  /** The function node: the `FuncDecl`, `Arrow` or `FunctionExpr`. */
  readonly function: Path;
  readonly params: Path;
  readonly name: string;
  /** The declaring module's resolved references, on the basis. */
  readonly sites: readonly ReferenceSite[];
}

/** A proven call of the target: its module and the `Call` node's basis occurrence. */
interface NfFunctionCallV1 {
  readonly module: WorkingModule;
  readonly file: NormFile;
  readonly call: Path;
}

export function applyParameterOperationV1(
  batch: NfParameterBatchV1,
  operation: ParameterOperation,
): void {
  const index = batch.index;
  const target: unknown = operation.target;
  if (
    target === null ||
    typeof target !== "object" ||
    (target as { kind?: unknown }).kind !== "node"
  ) {
    refuseRequest(index, "request-shape", "target", "target is a node handle of the declaration");
  }
  const located = batch.handle(operation.target);
  const node = nodeAtPath(located.module.root, located.path)!;
  if (located.path.length === 1 && ComponentDecl.is(node)) {
    componentParameterV1(batch, located.module, located.path, operation);
    return;
  }
  if (typeof operation.name !== "string" || !isBindingNameAtom(operation.name)) {
    refuseRequest(
      index,
      "invalid-identifier",
      "name",
      `${JSON.stringify(operation.name)} is not a parameter name`,
    );
  }
  const fn = functionTargetV1(batch, located.module, located.path);
  if (operation.kind === "parameter.add") functionParameterAdd(batch, fn, operation);
  else functionParameterRemove(batch, fn, operation);
}

/**
 * The function a `parameter.*` target names: a module-scope `function`, or a `const` with one
 * declarator initialized by an arrow or an anonymous function expression. Anything else refuses
 * KST_SOURCE_OPERATION_INAPPLICABLE `target`, as does a function that reads `arguments` or has a `this` parameter.
 */
function functionTargetV1(
  batch: NfParameterBatchV1,
  module: WorkingModule,
  path: Path,
): NfFunctionTargetV1 {
  const fail = (detail: string): never => refuseApply(batch.index, batch.kind(), "target", detail);
  const statement = nodeAtPath(module.root, path)!;
  if (path.length !== 1)
    fail(`the target is a ${statement.kind} inside a declaration, not a module-scope function`);
  let fnPath: Path;
  let name: string;
  if (FuncDecl.is(statement)) {
    fnPath = path;
    name = FuncDecl.name(statement);
  } else if (VarDecl.is(statement)) {
    const binder = VarDecl.target(statement);
    const init = VarDecl.init(statement);
    if (
      VarDecl.declKind(statement) !== "const" ||
      !Ident.is(binder) ||
      init === undefined ||
      !(Arrow.is(init) || FunctionExpr.is(init))
    ) {
      return fail(`the target is not a const initialized by an arrow or a function expression`);
    }
    if (FunctionExpr.is(init) && FunctionExpr.name(init) !== undefined) {
      fail(`${Ident.name(binder)} is a named function expression, whose name binds inside it`);
    }
    fnPath = [...path, VarDecl.slots.init];
    name = Ident.name(binder);
  } else {
    return fail(`the target is a ${statement.kind}, not a module-scope function`);
  }
  const sites = referenceSites(module.root, importLocalsOf(module));
  const variadic = sites.find(
    (site) =>
      site.name === "arguments" &&
      site.binder === null &&
      ownsArguments(module.root, fnPath, site.path),
  );
  if (variadic !== undefined)
    fail(`${name} reads arguments, so its arguments cannot be matched to parameters`);
  const list = nodeAtPath(module.root, [...fnPath, FunctionLike.slots.params])!;
  const first = (ParamList.params(list as never) as readonly Plain[])[0];
  if (first !== undefined && isThisParam(first))
    fail(
      `${name} has a \`this\` parameter, so its parameter positions are not its argument positions`,
    );
  return {
    module,
    file: module.observed!,
    statement: path,
    function: fnPath,
    params: [...fnPath, FunctionLike.slots.params],
    name,
    sites,
  };
}

/** `arguments` at `site` belongs to the function at `fn`: no ordinary function lies between them. */
function ownsArguments(root: Plain, fn: Path, site: Path): boolean {
  if (!isPrefix(fn, site)) return false;
  for (let depth = fn.length + 1; depth < site.length; depth += 1) {
    const node = nodeAtPath(root, site.slice(0, depth))!;
    if (FuncDecl.is(node) || FunctionExpr.is(node) || ComponentDecl.is(node)) return false;
  }
  return true;
}

/** The parameter list's simple parameter `name`, or a `target` refusal naming why there is none. */
function simpleParameter(
  batch: NfParameterBatchV1,
  fn: NfFunctionTargetV1,
  name: string,
  role: string,
): number {
  const list = nodeAtPath(fn.module.root, fn.params)!;
  const params = ParamList.params(list as never) as readonly Plain[];
  const at = params.findIndex((param) => Param.is(param) && Param.name(param) === name);
  if (at >= 0) return at;
  const destructured = paramListBindingNames(list as never).includes(name);
  return refuseApply(
    batch.index,
    batch.kind(),
    "target",
    destructured
      ? `${role} ${name} is bound by a destructuring or rest parameter of ${fn.name}, not a simple parameter`
      : `${fn.name} has no parameter ${name}`,
  );
}

/** Index of the first rest parameter of the list, or -1. */
function restIndex(list: Plain): number {
  return (ParamList.params(list as never) as readonly Plain[]).findIndex(
    (param) => PatternParam.is(param) && PatternParam.pattern(param).kind === "RestElement",
  );
}

const refusalSite = (
  file: NormFile | undefined,
  path: string,
  occurrence: Path,
  kind: string,
): NfRefusalSiteV1 => ({ path, line: nfSiteLineV1(file, occurrence), kind });

/**
 * Every use of the function must be a direct call, an import or a re-export; a `type` use is
 * allowed. Any other use, an unproven site, or a spread argument refuses KST_SOURCE_OPERATION_INAPPLICABLE
 * `unproven-reference` with the sites. Calls through an aliased or default import's local count.
 */
function functionCallsV1(
  batch: NfParameterBatchV1,
  fn: NfFunctionTargetV1,
): readonly NfFunctionCallV1[] {
  const files = new Map(batch.input.files.map((file) => [file.path, file]));
  const references = projectReferencesV1({
    files: batch.input.files,
    target: { path: fn.module.path, scope: [], name: fn.name, namespace: "value" },
  });
  const refused: NfRefusalSiteV1[] = references.unproven.map((site) =>
    refusalSite(files.get(site.path), site.path, site.occurrence, site.reason),
  );
  const calls: NfFunctionCallV1[] = [];
  const allowed = (site: NfReferenceSiteV1): boolean => {
    const root = files.get(site.path)!.nf as Plain;
    switch (site.kind) {
      case "declaration":
      case "re-export":
      case "type":
        return true;
      // A destructured key of an awaited `import()` binds a local whose calls the analysis does not follow.
      case "import":
        return ImportDecl.is(nodeAtPath(root, site.occurrence)!);
      case "call": {
        const parent = nodeAtPath(root, site.occurrence.slice(0, -1));
        return (
          parent !== undefined && Call.is(parent) && site.occurrence.at(-1) === Call.slots.callee
        );
      }
      default:
        return false;
    }
  };
  for (const site of references.sites) {
    if (!allowed(site)) {
      refused.push(refusalSite(files.get(site.path), site.path, site.occurrence, site.kind));
      continue;
    }
    if (site.kind !== "call") continue;
    const call = site.occurrence.slice(0, -1);
    const node = nodeAtPath(files.get(site.path)!.nf as Plain, call)!;
    if ((Call.args(node as never) as readonly Plain[]).some((arg) => arg.kind === "Spread")) {
      refused.push(refusalSite(files.get(site.path), site.path, call, "spread"));
      continue;
    }
    calls.push({ module: batch.modules.get(site.path)!, file: files.get(site.path)!, call });
  }
  if (refused.length > 0) {
    refuseApply(
      batch.index,
      batch.kind(),
      "unproven-reference",
      `${fn.name} is used other than by direct calls, imports and type uses, so not every argument list can be edited: ` +
        refused
          .slice(0, 3)
          .map((site) => `${site.path}:${site.line} (${site.kind})`)
          .join(", "),
      refused,
    );
  }
  return calls;
}

const argCount = (module: WorkingModule, call: Path): number =>
  Call.argCount(nodeAtPath(module.root, call)! as never);

/**
 * `add`: a parameter is a name the function does not bind and its code does not read from outside.
 * A parameter or local of that name refuses KST_EDIT_OPERATION_REFUSED `name-collision`; a read of an outer binding or
 * global of that name, which the new parameter would capture, refuses `capture`.
 */
function refuseParameterNameV1(fn: NfFunctionTargetV1, name: string): void {
  if (namesBoundWithin(nodeAtPath(fn.module.root, fn.function)!).has(name)) {
    refuseNf(
      "name-collision",
      fn.module.path,
      `${fn.name} already binds ${name} as a parameter or local`,
    );
  }
  const outer = fn.sites.find(
    (site) =>
      site.namespace === "value" &&
      site.name === name &&
      isPrefix(fn.function, site.path) &&
      !(Array.isArray(site.binder) && isPrefix(fn.function, site.binder)),
  );
  if (outer !== undefined) {
    refuseNf(
      "capture",
      fn.module.path,
      `${fn.name} reads ${name} from outside at line ${nfSiteLineV1(fn.file, outer.path)}; ` +
        `a parameter ${name} would capture that read`,
    );
  }
}

/** The insertion index a placement names in the parameter list. */
function placementIndex(
  batch: NfParameterBatchV1,
  fn: NfFunctionTargetV1,
  placement: NfParameterPlacementV1 | undefined,
): number {
  const list = nodeAtPath(fn.module.root, fn.params)!;
  const shape =
    'placement is { kind: "first" | "last" } or { kind: "before" | "after", parameter }';
  if (placement === undefined || placement === null || typeof placement !== "object") {
    return refuseRequest(
      batch.index,
      "request-shape",
      "placement",
      `a function parameter needs a placement: ${shape}`,
    );
  }
  switch (placement.kind) {
    case "first":
      return 0;
    case "last":
      return ParamList.paramCount(list as never);
    case "before":
    case "after": {
      if (typeof placement.parameter !== "string")
        return refuseRequest(batch.index, "request-shape", "placement", shape);
      const at = simpleParameter(batch, fn, placement.parameter, "placement parameter");
      return placement.kind === "before" ? at : at + 1;
    }
    default:
      return refuseRequest(batch.index, "request-shape", "placement", shape);
  }
}

/**
 * The new `Param`, lowered from `(<name>?: <type>) => {}` in the declaring module. The type text
 * must stay a type: anything that changes the arrow's shape refuses `request-shape`.
 */
function loweredParameter(
  batch: NfParameterBatchV1,
  fn: NfFunctionTargetV1,
  operation: ParameterAdd,
  at: number,
): Plain {
  const source = `(${operation.name}${operation.optional === true ? "?" : ""}: ${operation.type}) => {}`;
  const notOneType = (): never =>
    refuseRequest(
      batch.index,
      "request-shape",
      "type",
      `type ${JSON.stringify(operation.type)} is not one parameter type`,
    );
  let nodes: readonly Plain[];
  try {
    nodes = batch.operand(
      fn.module,
      { parent: fn.params, index: at, replace: false },
      "expression",
      source,
    );
  } catch (error) {
    // The type text broke the arrow it was written into, so it is not one type.
    if (error instanceof NfOperationRefusal && error.code === "KST_SOURCE_OPERATION_INAPPLICABLE")
      notOneType();
    throw error;
  }
  const arrow = nodes[0];
  const list = arrow !== undefined && Arrow.is(arrow) ? (Arrow.params(arrow) as Plain) : undefined;
  const param =
    list === undefined || ParamList.paramCount(list as never) !== 1
      ? undefined
      : (ParamList.param(list as never, 0) as Plain);
  const body = arrow !== undefined && Arrow.is(arrow) ? (Arrow.body(arrow) as Plain) : undefined;
  if (
    nodes.length !== 1 ||
    param === undefined ||
    !Param.is(param) ||
    Param.name(param) !== operation.name ||
    Param.default(param) !== undefined ||
    Arrow.async(arrow as never) ||
    Arrow.returnType(arrow as never) !== undefined ||
    Arrow.typeParams(arrow as never) !== undefined ||
    body === undefined ||
    !Block.is(body) ||
    Block.statementCount(body) !== 0
  ) {
    return notOneType();
  }
  return param;
}

/**
 * The `type`, `optional` and `value` fields of an add, checked; returns `value`. A required
 * parameter or prop without a value refuses `request-shape`.
 */
function addValueV1(
  batch: NfParameterBatchV1,
  operation: ParameterAdd,
  what: "parameter" | "prop",
): string | undefined {
  const index = batch.index;
  const passes = what === "parameter" ? "each call passes" : "each JSX use passes";
  if (typeof operation.type !== "string" || operation.type.trim() === "") {
    refuseRequest(index, "request-shape", "type", `type is the new ${what}'s type text`);
  }
  if (operation.optional !== undefined && typeof operation.optional !== "boolean") {
    refuseRequest(index, "request-shape", "optional", "optional is a boolean");
  }
  const value: unknown = operation.value;
  if (value !== undefined && (typeof value !== "string" || value.trim() === "")) {
    refuseRequest(index, "request-shape", "value", `value is the TSX expression ${passes}`);
  }
  if (value === undefined && operation.optional !== true) {
    refuseRequest(
      index,
      "request-shape",
      "value",
      `a required ${what} needs a value that ${passes}`,
    );
  }
  return value as string | undefined;
}

function functionParameterAdd(
  batch: NfParameterBatchV1,
  fn: NfFunctionTargetV1,
  operation: ParameterAdd,
): void {
  const index = batch.index;
  const kind = batch.kind();
  const value = addValueV1(batch, operation, "parameter");
  const at = placementIndex(batch, fn, operation.placement);
  const list = nodeAtPath(fn.module.root, fn.params)!;
  const rest = restIndex(list);
  if (rest >= 0 && rest <= at) {
    refuseApply(
      index,
      kind,
      "target",
      `${fn.name} has a rest parameter at or before the new parameter's position`,
    );
  }
  refuseParameterNameV1(fn, operation.name);
  const param = loweredParameter(batch, fn, operation, at);
  const params = [...(ParamList.params(list as never) as readonly Plain[])];
  params.splice(at, 0, param);
  try {
    validateNode(issue({ kind: "ParamList", atoms: [], children: params }));
  } catch (error) {
    if (!(error instanceof IrError)) throw error;
    refuseApply(
      index,
      kind,
      "placement",
      `a ${operation.optional === true ? "optional" : "required"} parameter cannot go at position ${at}: ` +
        "a required parameter cannot follow an optional one, and nothing follows a rest parameter",
    );
  }
  const calls = functionCallsV1(batch, fn);
  const short = calls.filter((call) => argCount(call.module, call.call) < at);
  if (value !== undefined && short.length > 0) {
    refuseApply(
      index,
      kind,
      "target",
      `a call passes fewer than ${at} arguments, so its value would bind to an earlier parameter`,
      short.map((call) => refusalSite(call.file, call.module.path, call.call, "call")),
    );
  }
  const passing = calls.filter((call) => argCount(call.module, call.call) > at);
  if (value === undefined && passing.length > 0) {
    refuseApply(
      index,
      kind,
      "target",
      `a call passes an argument at or after position ${at}; give a value to insert before it`,
      passing.map((call) => refusalSite(call.file, call.module.path, call.call, "call")),
    );
  }
  const sites: NfEditedSiteV1[] = [
    { path: fn.module.path, occurrence: [...fn.statement], change: { kind: "node" } },
  ];
  const statement = track(fn.module, fn.statement);
  const edits =
    value === undefined
      ? []
      : calls.map((call) => ({ call, tracker: track(call.module, call.call) }));
  batch.insert(fn.module, fn.params, at, [param]);
  const inserted: {
    readonly module: WorkingModule;
    readonly tracker: Tracker;
    readonly call: NfFunctionCallV1;
  }[] = [];
  for (const { call, tracker } of edits) {
    const path = tracker.path!;
    const slot = Call.argSlot(nodeAtPath(call.module.root, path)! as never, at);
    const nodes = batch.operand(
      call.module,
      { parent: path, index: slot, replace: false },
      "expression",
      value as string,
    );
    const node = nodes[0];
    if (
      nodes.length !== 1 ||
      node === undefined ||
      !(
        EXPR_KINDS.has(node.kind as never) ||
        node.kind === "Element" ||
        node.kind === "Fragment" ||
        node.kind === "PropRead"
      )
    ) {
      refuseRequest(index, "request-shape", "value", "value must be exactly one expression");
    }
    inserted.push({
      module: call.module,
      tracker: batch.insert(call.module, path, slot, [node])[0]!,
      call,
    });
    sites.push({ path: call.module.path, occurrence: [...call.call], change: { kind: "node" } });
  }
  refuseOpenValuesV1(inserted);
  batch.results.push({ status: "changed", units: [statement], sites });
}

/**
 * `value` is closed: at each inserted site, every name it reads resolves to a known global or to a
 * binding the value declares itself; `this`, `import.meta` and `import()` refuse. Otherwise one value
 * could mean a different binding at each caller (KST_EDIT_OPERATION_REFUSED `capture`). `call` locates the call or JSX
 * element that receives the value.
 */
function refuseOpenValuesV1(
  inserted: readonly {
    readonly module: WorkingModule;
    readonly tracker: Tracker;
    readonly call: Pick<NfFunctionCallV1, "file" | "call">;
  }[],
): void {
  for (const module of new Set(inserted.map((entry) => entry.module))) {
    const values = inserted.filter(
      (entry) => entry.module === module && entry.tracker.path !== null,
    );
    let sites: readonly ReferenceSite[] | undefined;
    for (const { tracker, call } of values) {
      const at = tracker.path!;
      const where = `${module.path}:${nfSiteLineV1(call.file, call.call)}`;
      // Runtime-analysis walker: receivers and module-relative forms the value evaluates.
      const contextual = (node: Plain): string | undefined => {
        if (node.kind === "This") return "this";
        if (node.kind === "ImportMetaEnv") return "import.meta";
        if (node.kind === "DynamicImport") return "import()";
        let found: string | undefined;
        forEachRuntimeChild(node, (child) => {
          found ??= contextual(child as Plain);
        });
        return found;
      };
      const form = contextual(nodeAtPath(module.root, at)!);
      if (form !== undefined)
        refuseNf(
          "capture",
          module.path,
          `the value reads ${form}, which means something else at each use (${where})`,
        );
      sites ??= referenceSites(module.root, importLocalsOf(module), true);
      const open = sites.find(
        (site) =>
          isPrefix(at, site.path) &&
          (Array.isArray(site.binder)
            ? !isPrefix(at, site.binder)
            : site.binder === "import" ||
              (site.namespace === "value" && !isKnownGlobal(site.name))),
      );
      if (open !== undefined) {
        refuseNf(
          "capture",
          module.path,
          `the value reads ${open.name}, which is not a global or a binding of the value itself ` +
            `at the use at ${where}; pass a closed value or make the change with Patch`,
        );
      }
    }
  }
}

/** A removed default or argument without an effect: a literal, an identifier or a function expression. */
function isEffectFreeArgumentV1(node: Plain): boolean {
  switch (node.kind) {
    case "StrLit":
    case "NumLit":
    case "BoolLit":
    case "NullLit":
    case "Ident":
    case "Arrow":
    case "FunctionExpr":
      return true;
    case "TemplateLit":
      return TemplateLit.substitutionCount(node as never) === 0;
    case "Unary": {
      const operand = Unary.operand(node as never) as Plain;
      return (
        (Unary.op(node as never) === "-" || Unary.op(node as never) === "+") &&
        operand?.kind === "NumLit"
      );
    }
    default:
      return false;
  }
}

function functionParameterRemove(
  batch: NfParameterBatchV1,
  fn: NfFunctionTargetV1,
  operation: ParameterRemove,
): void {
  const index = batch.index;
  const kind = batch.kind();
  const module = fn.module;
  const at = simpleParameter(batch, fn, operation.name, "parameter");
  const reads = fn.sites.filter(
    (site) =>
      site.name === operation.name &&
      Array.isArray(site.binder) &&
      samePath(site.binder, fn.function),
  );
  if (reads.length > 0) {
    refuseApply(
      index,
      kind,
      "still-referenced",
      `${fn.name} still reads ${operation.name}; remove those reads first`,
      reads.map((site) =>
        refusalSite(fn.file, module.path, site.path, site.inType ? "type" : "value"),
      ),
    );
  }
  const paramPath = [...fn.params, at];
  const fallback = Param.default(nodeAtPath(module.root, paramPath)! as never) as Plain | undefined;
  if (fallback !== undefined && !isEffectFreeArgumentV1(fallback)) {
    refuseNf(
      "capture",
      module.path,
      `the default of ${operation.name} can have an effect that removing it would drop`,
    );
  }
  const calls = functionCallsV1(batch, fn).filter((call) => argCount(call.module, call.call) > at);
  for (const call of calls) {
    const arg = Call.arg(nodeAtPath(call.module.root, call.call)! as never, at) as Plain;
    if (!isEffectFreeArgumentV1(arg)) {
      refuseNf(
        "capture",
        call.module.path,
        `the argument for ${operation.name} at ${call.module.path}:` +
          `${nfSiteLineV1(call.file, call.call)} can have an effect that removing it would drop`,
      );
    }
  }
  refuseRemovedComments(module, paramPath);
  const removed = calls.map((call) => ({
    call,
    path: [...call.call, Call.argSlot(nodeAtPath(call.module.root, call.call)! as never, at)],
  }));
  for (const { call, path } of removed) refuseRemovedComments(call.module, path);
  const sites: NfEditedSiteV1[] = [
    { path: module.path, occurrence: paramPath, change: { kind: "subtree" } },
    ...removed.map(({ call, path }): NfEditedSiteV1 => ({
      path: call.module.path,
      occurrence: path,
      change: { kind: "subtree" },
    })),
  ];
  const statement = track(module, fn.statement);
  // Trackers follow each argument through earlier removals in its module; one inside a removed argument goes with it.
  const trackers = removed.map(({ call, path }) => ({
    module: call.module,
    tracker: track(call.module, path),
  }));
  batch.remove(module, paramPath);
  for (const { module: owner, tracker } of trackers)
    if (tracker.path !== null) batch.remove(owner, tracker.path);
  batch.results.push({ status: "changed", units: [statement], sites });
}

// ---- the component form: the parameter is a prop -------------------------------------------------

/** The local a component without a props parameter gains for its first prop. */
const PROPS_LOCAL = "props";

/**
 * `parameter.add`/`remove` on a component: the parameter is a prop. `placement` refuses:
 * a prop has no position. `children` and `ref` refuse: Solid gives them meaning.
 */
function componentParameterV1(
  batch: NfParameterBatchV1,
  module: WorkingModule,
  path: Path,
  operation: ParameterOperation,
): void {
  const index = batch.index;
  const kind = batch.kind();
  const name: unknown = operation.name;
  if (typeof name !== "string" || !isPropNameV1(name)) {
    refuseRequest(
      index,
      "invalid-identifier",
      "name",
      `${JSON.stringify(name)} is not an identifier name that can name a prop`,
    );
  }
  if (RESERVED_PROP_NAMES.has(name))
    refuseRequest(
      index,
      "request-shape",
      "name",
      `${name} is not an ordinary prop: Solid gives it meaning`,
    );
  if ((operation as { readonly placement?: unknown }).placement !== undefined) {
    refuseRequest(
      index,
      "request-shape",
      "placement",
      "placement applies to a function parameter; a prop has no position",
    );
  }
  const fail: NfPropsFailV1 = (reason, detail, sites) =>
    refuseApply(index, kind, reason, detail, sites);
  const project = nfProjectFilesV1(batch.input.files);
  const component = componentAtV1(module.observed!, path, fail);
  const type = propsTypeV1(project, component, fail);
  const target: PropTarget = { batch, project, module, component, type, fail };
  if (operation.kind === "parameter.add") componentPropAdd(target, operation);
  else componentPropRemove(target, name);
}

interface PropTarget {
  readonly batch: NfParameterBatchV1;
  readonly project: NfProjectFilesV1;
  /** The component's working module. */
  readonly module: WorkingModule;
  readonly component: NfComponentV1;
  readonly type: NfPropsTypeV1 | undefined;
  readonly fail: NfPropsFailV1;
}

/**
 * A `value` add and a remove edit every use, so every use must be a JSX tag without a spread, and
 * the props local must not be used whole (spread, passed, destructured, `splitProps`): a whole use
 * may forward or read any prop. Otherwise KST_SOURCE_OPERATION_INAPPLICABLE `unproven-reference` with the sites. A whole use
 * that reads one static prop (`props["x"]`, `props?.x`) is the caller's read check.
 */
function refuseUnprovenPropUses(
  target: PropTarget,
  uses: NfComponentUsesV1,
  whole: readonly NfPropsWholeUseV1[],
  what: string,
): void {
  const { project, component } = target;
  const unproven: NfRefusalSiteV1[] = [
    ...uses.other,
    ...whole
      .filter((use) => use.prop === undefined)
      .map((use) => project.site(component.file.path, use.occurrence, "props")),
    ...uses.jsx
      .filter((use) => use.spread)
      .map((use) => project.site(use.path, use.occurrence, "spread")),
  ];
  if (unproven.length > 0) {
    target.fail(
      "unproven-reference",
      `${component.name} or its props are used other than by JSX tags without a spread and ` +
        `props.<name> reads, so not every use can ${what}: ` +
        unproven
          .slice(0, 3)
          .map((site) => `${site.path}:${site.line} (${site.kind})`)
          .join(", "),
      unproven,
    );
  }
}

const elementAt = (project: NfProjectFilesV1, use: NfComponentJsxUseV1): Plain =>
  nodeAtPath(project.at.get(use.path)!.nf as Plain, use.occurrence)!;

/**
 * The component's function as `refuseParameterNameV1` reads it, to check a new `props` local: a
 * local of that name refuses `name-collision`, a read of an outer `props` refuses `capture`.
 */
function refusePropsLocal(target: PropTarget): void {
  const { module, component } = target;
  refuseParameterNameV1(
    {
      module,
      file: component.file,
      statement: component.statement,
      function: component.statement,
      params: [...component.statement, ComponentDecl.slots.params],
      name: component.name,
      sites: referenceSites(module.root, importLocalsOf(module)),
    },
    PROPS_LOCAL,
  );
}

/**
 * The new props-type member, lowered from `type T = { <name>?: <type> }` in the component's module.
 * Returns the member and the type annotation that holds it alone. The type text must stay one
 * type: anything that changes the alias's shape refuses `request-shape`.
 */
function loweredPropMember(
  target: PropTarget,
  operation: ParameterAdd,
): { readonly member: Plain; readonly annotation: Plain } {
  const { batch, module } = target;
  const optional = operation.optional === true;
  const notOneType = (): never =>
    refuseRequest(
      batch.index,
      "request-shape",
      "type",
      `type ${JSON.stringify(operation.type)} is not one prop type`,
    );
  let nodes: readonly Plain[];
  try {
    nodes = batch.operand(
      module,
      { parent: [], index: statementsOf(module.root).length, replace: false },
      "declaration",
      `type Props = { ${operation.name}${optional ? "?" : ""}: ${operation.type} };`,
    );
  } catch (error) {
    // The type text broke the alias it was written into, so it is not one type.
    if (error instanceof NfOperationRefusal && error.code === "KST_SOURCE_OPERATION_INAPPLICABLE")
      notOneType();
    throw error;
  }
  const alias = nodes[0];
  if (
    nodes.length !== 1 ||
    alias === undefined ||
    !TypeAliasDecl.is(alias) ||
    TypeAliasDecl.typeParams(alias) !== undefined
  ) {
    return notOneType();
  }
  const annotation = TypeAliasDecl.type(alias) as Plain;
  const object = TypeAnn.type(annotation as never) as Plain;
  const member =
    ObjectType.is(object) && ObjectType.memberCount(object) === 1
      ? (ObjectType.member(object, 0) as Plain)
      : undefined;
  if (
    member === undefined ||
    !PropertySig.is(member) ||
    PropertySig.name(member) !== operation.name ||
    PropertySig.readonly(member) ||
    PropertySig.optional(member) !== optional
  ) {
    return notOneType();
  }
  return { member, annotation };
}

/**
 * `add`: the member joins the props type, after its last member; a component without a props
 * parameter gets `props: { <name>: <type> }`. With `value`, every JSX use gains the attribute after
 * its last attribute. An optional add without `value` changes only the props type.
 */
function componentPropAdd(target: PropTarget, operation: ParameterAdd): void {
  const { batch, project, module, component, type } = target;
  const value = addValueV1(batch, operation, "prop");
  const name = operation.name;
  const own = component.file.path;
  const root = component.file.nf as Plain;
  const collision = (detail: string, site?: string): never =>
    refuseNf("name-collision", own, `${detail}; choose another name`, {
      name,
      ...(site === undefined ? {} : { site }),
    });
  if (type !== undefined && propMemberPathsV1(root, type, name).length > 0)
    collision(`${component.name} already has prop ${name}`);
  const { reads, whole } = componentPropReadsV1(component);
  const read = reads.find((entry) => entry.prop === name) ?? whole.find((use) => use.prop === name);
  if (read !== undefined)
    collision(`${component.name} already reads ${name} at ${project.line(own, read.occurrence)}`);
  const uses = componentUsesV1(project, component);
  const passing = uses.jsx.find(
    (use) => propAttributesV1(elementAt(project, use), name).length > 0,
  );
  if (passing !== undefined) {
    const site = project.line(passing.path, passing.occurrence);
    refuseNf(
      "name-collision",
      passing.path,
      `the use of ${component.name} at ${site} already passes ${name}; choose another name`,
      { name, site },
    );
  }
  if (component.params === undefined) refusePropsLocal(target);
  if (value !== undefined) refuseUnprovenPropUses(target, uses, whole, `pass ${name}`);
  const { member, annotation } = loweredPropMember(target, operation);

  const edited = type?.statement ?? component.statement;
  const sites: NfEditedSiteV1[] = [
    { path: own, occurrence: [...edited], change: { kind: "node" } },
  ];
  const unit = track(module, component.statement);
  const edits = (value === undefined ? [] : uses.jsx).map((use) => {
    const owner = batch.modules.get(use.path)!;
    return { use, module: owner, tracker: track(owner, use.occurrence) };
  });
  if (type !== undefined) {
    batch.insert(module, type.members, childCount(nodeAtPath(module.root, type.members)!), [
      member,
    ]);
  } else {
    batch.replace(module, [...component.statement, ComponentDecl.slots.params], {
      kind: "ComponentPropsParam",
      atoms: [PROPS_LOCAL],
      children: [annotation],
    });
  }
  const inserted: {
    readonly module: WorkingModule;
    readonly tracker: Tracker;
    readonly call: Pick<NfFunctionCallV1, "file" | "call">;
  }[] = [];
  for (const { use, module: owner, tracker } of edits) {
    const element = tracker.path!;
    const list = [...element, Element.slots.attrList];
    const at = Element.attrCount(nodeAtPath(owner.root, element)! as never);
    const nodes = batch.operand(
      owner,
      { parent: list, index: at, replace: false },
      "expression",
      value!,
    );
    const node = nodes[0];
    if (
      nodes.length !== 1 ||
      node === undefined ||
      !(
        EXPR_KINDS.has(node.kind as never) ||
        node.kind === "Element" ||
        node.kind === "Fragment" ||
        node.kind === "PropRead"
      )
    ) {
      refuseRequest(batch.index, "request-shape", "value", "value must be exactly one expression");
    }
    const attr = batch.insert(owner, list, at, [
      { kind: "Attr", atoms: [name], children: [node] },
    ])[0]!;
    inserted.push({
      module: owner,
      tracker: attr,
      call: { file: project.at.get(use.path)!, call: use.occurrence },
    });
    sites.push({ path: use.path, occurrence: [...use.occurrence], change: { kind: "node" } });
  }
  refuseOpenValuesV1(inserted);
  batch.results.push({ status: "changed", units: [unit], sites });
}

/**
 * `remove`: the member leaves the props type, a destructured binding of it leaves the parameter,
 * and the attribute leaves every JSX use. The component must not read the prop, and a removed
 * attribute value must have no effect: Solid evaluates it where the element is created, even when
 * the prop is never read. Removing the last destructured binding leaves `props: <type>`.
 */
function componentPropRemove(target: PropTarget, name: string): void {
  const { batch, project, module, component, type, fail } = target;
  const own = component.file.path;
  const root = component.file.nf as Plain;
  const members = type === undefined ? [] : propMemberPathsV1(root, type, name);
  if (members.length === 0) fail("target", `${component.name} has no prop ${name}`);
  const { reads, whole } = componentPropReadsV1(component);
  const still: NfRefusalSiteV1[] = [
    ...reads
      .filter((entry) => entry.prop === name && entry.kind !== "binding")
      .map((entry) => project.site(own, entry.occurrence, entry.kind)),
    ...whole
      .filter((use) => use.prop === name)
      .map((use) => project.site(own, use.occurrence, "props")),
  ];
  if (still.length > 0)
    fail(
      "still-referenced",
      `${component.name} still reads ${name}; remove those reads first`,
      still,
    );
  const uses = componentUsesV1(project, component);
  refuseUnprovenPropUses(target, uses, whole, `drop ${name}`);
  const attributes = uses.jsx.flatMap((use) => {
    const element = elementAt(project, use);
    return propAttributesV1(element, name).map((at) => ({
      use,
      module: batch.modules.get(use.path)!,
      path: [...use.occurrence, ...Element.attrPath(element as never, at)],
    }));
  });
  for (const { use, path } of attributes) {
    const attr = nodeAtPath(project.at.get(use.path)!.nf as Plain, path)!;
    if (!isEffectFreeArgumentV1(Attr.value(attr as never) as Plain)) {
      refuseNf(
        "capture",
        use.path,
        `the value of ${name} at ${project.line(use.path, use.occurrence)} can have an effect that ` +
          "removing it would drop: Solid evaluates it where the element is created",
      );
    }
  }
  const binding = reads.find((entry) => entry.kind === "binding" && entry.prop === name);
  const params = component.params === undefined ? undefined : nodeAtPath(root, component.params)!;
  const lastBinding =
    binding !== undefined &&
    params !== undefined &&
    ComponentParams.is(params) &&
    ComponentParams.bindingCount(params) === 1;
  if (lastBinding) refusePropsLocal(target);
  for (const member of members) refuseRemovedComments(module, member);
  for (const { use, module: owner, path } of attributes) {
    const beside =
      owner.comments.kind === "table"
        ? owner.comments.rows.find(
            ({ row, owner: holder }) =>
              row.jsxAttribute === name &&
              holder.path !== null &&
              samePath(holder.path, use.occurrence),
          )
        : undefined;
    if (beside !== undefined) {
      refuseNf(
        "comment-placement",
        use.path,
        `the comment ${JSON.stringify(beside.row.text)} stands at the removed ${name}; ` +
          "move or delete it explicitly",
      );
    }
    refuseRemovedComments(owner, path);
  }

  const sites: NfEditedSiteV1[] = [
    ...members.map((member): NfEditedSiteV1 => ({
      path: own,
      occurrence: [...member],
      change: { kind: "subtree" },
    })),
    ...(binding === undefined
      ? []
      : [
          {
            path: own,
            occurrence: [...component.params!],
            change: { kind: "node" },
          } satisfies NfEditedSiteV1,
        ]),
    ...[
      ...new Map(
        attributes.map(({ use }) => [`${use.path}\0${use.occurrence.join(".")}`, use]),
      ).values(),
    ].map((use): NfEditedSiteV1 => ({
      path: use.path,
      occurrence: [...use.occurrence],
      change: { kind: "attribute", name },
    })),
  ];
  const unit = track(module, component.statement);
  if (binding !== undefined) {
    // An atom change moves no node: the parameter keeps its place and its type.
    const node = nodeAtPath(module.root, component.params!)! as never;
    // The parameter's own child: a `TypeAnn`, or `Missing` under a declarator type.
    const type = childAt(node as Plain, ComponentParams.slots.type);
    const kept = Array.from({ length: ComponentParams.bindingCount(node) }, (_, at) => at).filter(
      (at) => at !== binding.index,
    );
    const next: Plain = lastBinding
      ? { kind: ComponentPropsParam.kind, atoms: [PROPS_LOCAL], children: [type] }
      : {
          kind: ComponentParams.kind,
          atoms: kept.flatMap((at) => [
            ComponentParams.bindingProp(node, at),
            ComponentParams.bindingLocal(node, at),
          ]),
          children: [type],
        };
    module.root = replaceAt(module.root, component.params!, next);
    module.changed = true;
  }
  // Trackers follow each node through earlier removals in its module.
  const removed = [
    ...members.map((member) => ({ module, tracker: track(module, member) })),
    ...attributes.map(({ module: owner, path }) => ({
      module: owner,
      tracker: track(owner, path),
    })),
  ];
  for (const { module: owner, tracker } of removed)
    if (tracker.path !== null) batch.remove(owner, tracker.path);
  batch.results.push({ status: "changed", units: [unit], sites });
}
