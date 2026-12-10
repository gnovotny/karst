import {
  bindingNames,
  captureTargetCanonicalKey,
  childAt,
  childCount,
  compiledServerCallableParts,
  CONTINUOUS_CHAIN_ATOM,
  declarationLocalNames,
  declarationReferences,
  HOIST_EXCLUSIONS,
  HTTP_METHOD_EXPORT_NAMES,
  INLINE_SERVER_FUNCTION_NAME,
  isImmutableNfNode,
  isRuntimeChild,
  isServerModuleExport,
  isServerTierFunction,
  moduleImportLocalsOf,
  OPTIONAL_CHAIN_ATOM,
  resolutionCacheV1,
  resolveExportV1,
  retainedServerCallableParts,
  someRuntimeChild,
  type DeclIndex,
  type DeclNode,
  type NormNode,
  type RoutingConfigurationV1,
  forEachRuntimeChild,
  unwrapAsExpr,
  walkLexicalScopes,
  constantImportSpecifierV1,
  staticStringValue,
} from "@karst/nf-core";
import {
  ArrayPattern,
  Arrow,
  Assign,
  Block,
  Call,
  Case,
  ChainCall,
  ChainIndex,
  ChainMember,
  ChainSegment,
  ClassDecl,
  ClassField,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  Default,
  DynamicImport,
  Element,
  For,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  FunctionType,
  ForOf,
  Ident,
  ImportDecl,
  Index,
  InlineServerCallableDecl,
  InlineServerFunction,
  Member,
  Module,
  ObjectPattern,
  OptionalChain,
  Param,
  ParamList,
  PatternDefault,
  PatternParam,
  PatternProp,
  SideEffectImport,
  Super,
  SwitchStmt,
  This,
  Try,
  TypeAnn,
  TypeRef,
  Update,
  VarDecl,
} from "@karst/nf-core/nodes";
import { type TransportTupleContract, type TransportValueContract } from "@karst/server-operation";

import { projectPathSet, resolveSpecifier, moduleStatements } from "@karst/nf-core";
import { workCount } from "@karst/crypto/work";
import type { ServerOperationQueryRootsV1 } from "./native-data-classification";
import { NormalizeError } from "./proto";
import { freezeValueContract, reifyTypeNode, type ReifyResult } from "./transport-type";
import { RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER } from "./reserved-capabilities";

export interface ServerOperationAdmissionFile {
  readonly path: string;
  readonly module: DeclNode;
  readonly imports?: readonly {
    readonly local: string;
    readonly imported: string;
    readonly specifier: string;
  }[];
}

const EMPTY_SERVER_OPERATION_QUERY_ROOTS: ServerOperationQueryRootsV1 = Object.freeze({
  named: new Set<string>(),
});

export interface ReifiedServerFunctionTransport {
  readonly args: TransportTupleContract;
  readonly result: TransportValueContract;
}

const COLLECTION_READ_METHODS: ReadonlySet<string> = new Set([
  "find",
  "findById",
  "findOne",
  "count",
  "aggregate",
  "distinct",
  "relationshipOptions",
]);
const COLLECTION_OPERATION_METHODS: ReadonlySet<string> = new Set([
  ...COLLECTION_READ_METHODS,
  "create",
  "createMany",
  "update",
  "remove",
  "updateMany",
  "removeMany",
  "transaction",
]);

/**
 * A server call awaits either a direct value or a Promise. The annotation
 * describes the transported result; it does not classify the declaration or
 * choose how it executes.
 */
function serverResult(type: DeclNode): ReifyResult {
  if (
    TypeRef.is(type) &&
    TypeRef.segmentCount(type) === 1 &&
    TypeRef.segment(type, 0) === "Promise" &&
    TypeRef.argCount(type) === 1
  ) {
    const promised = reifyTypeNode(TypeRef.arg(type, 0));
    if (promised.ok) return promised;
  }
  return reifyTypeNode(type);
}

function containsNativeTransport(contract: TransportValueContract): boolean {
  switch (contract.kind) {
    case "form-data":
    case "url-search-params":
      return true;
    case "array":
      return containsNativeTransport(contract.element);
    case "tuple":
      return contract.elements.some(containsNativeTransport);
    case "object":
      return Object.values(contract.fields).some(containsNativeTransport);
    case "union":
      return contract.variants.some(containsNativeTransport);
    default:
      return false;
  }
}

/** Derive immutable argument/result DATA from one canonical declaration. */
export function reifyServerFunctionTransport(
  declaration: DeclNode,
): ReifiedServerFunctionTransport | null {
  const interpreted = retainedServerCallableParts(declaration);
  const compiled = compiledServerCallableParts(declaration);
  const parts = interpreted ?? compiled;
  if (parts === null) return null;
  if (parts.form === "evaluated-module-export") {
    const contract: DeclNode | undefined = TypeAnn.is(parts.contract)
      ? TypeAnn.type(parts.contract)
      : undefined;
    if (
      contract === undefined ||
      !FunctionType.is(contract) ||
      FunctionType.typeParams(contract) !== undefined
    )
      return null;
    const elements: TransportValueContract[] = [];
    for (const parameter of ParamList.params(
      FunctionType.params(contract),
    ) as readonly DeclNode[]) {
      // A destructured or rest parameter is a `PatternParam`; `this` is no transported argument.
      const annotation: DeclNode | undefined = Param.is(parameter)
        ? Param.type(parameter)
        : undefined;
      if (
        !Param.is(parameter) ||
        Param.name(parameter) === "this" ||
        Param.optional(parameter) ||
        Param.default(parameter) !== undefined ||
        annotation === undefined
      )
        return null;
      const reified = reifyTypeNode(TypeAnn.type(annotation as never));
      if (!reified.ok) return null;
      if (
        containsNativeTransport(reified.contract) &&
        reified.contract.kind !== "form-data" &&
        reified.contract.kind !== "url-search-params"
      )
        return null;
      elements.push(reified.contract);
    }
    const nativeIndexes = elements.flatMap((element, index) =>
      element.kind === "form-data" || element.kind === "url-search-params" ? [index] : [],
    );
    if (
      nativeIndexes.length > 1 ||
      (nativeIndexes.length === 1 && nativeIndexes[0] !== elements.length - 1)
    )
      return null;
    const result = serverResult(FunctionType.returns(contract));
    if (!result.ok || containsNativeTransport(result.contract)) return null;
    return Object.freeze({
      args: Object.freeze({ elements: Object.freeze(elements) }),
      result: freezeValueContract(result.contract),
    });
  }
  // Solid's boundary does not turn TypeScript annotations into runtime
  // behavior. Direct server functions therefore use one canonical transport
  // contract regardless of whether annotations are present or what they say.
  const parameters = ParamList.is(parts.parameters) ? ParamList.params(parts.parameters) : [];
  // A trailing rest parameter takes every argument past the named ones; the trailing action
  // position (a native form) is then the rest contract.
  const last = parameters.at(-1);
  const variadic =
    last !== undefined &&
    PatternParam.is(last) &&
    PatternParam.pattern(last).kind === "RestElement";
  const named = variadic ? parameters.slice(0, -1) : parameters;
  const elements = named.map((_, index) =>
    freezeValueContract({
      kind: !variadic && index === named.length - 1 ? "server-function-argument" : "canonical",
    }),
  );
  const optionalFrom = named.findIndex((param) =>
    Param.is(param)
      ? Param.optional(param)
      : PatternParam.is(param) && PatternParam.optional(param),
  );
  return Object.freeze({
    args: Object.freeze({
      elements: Object.freeze(elements),
      ...(optionalFrom < 0 ? {} : { optionalFrom }),
      ...(variadic ? { rest: freezeValueContract({ kind: "server-function-argument" }) } : {}),
    }),
    result: freezeValueContract({ kind: "canonical" }),
  });
}

type ServerOperationLocation =
  | {
      readonly declaration: string;
      readonly modulePath?: string;
      readonly rewrite?: string;
    }
  | { readonly callSite: string; readonly rewrite?: string };

export function failServerOperation(reason: string, location: ServerOperationLocation): never {
  throw new NormalizeError(
    "KST_SERVER_FUNCTION_INVALID",
    `server-operation admission refused: ${reason}`,
    {
      id: "fix-server-operation",
      params: { reason, ...location },
    },
  );
}

function rootName(node: DeclNode): string | null {
  let current = node;
  while (true) {
    // Split kind: CollectionDecl cannot reach here (module-level declaration; this reads callees
    // and assignment targets inside function bodies).
    const next: DeclNode | undefined = Call.is(current)
      ? Call.callee(current)
      : Member.is(current)
        ? Member.object(current)
        : Index.is(current)
          ? Index.object(current)
          : undefined;
    if (next === undefined) break;
    current = next;
  }
  return Ident.is(current) ? Ident.name(current) : null;
}

function staticMemberName(node: DeclNode): string | undefined {
  if (Member.is(node)) return Member.name(node);
  return Index.is(node) ? staticStringValue(Index.index(node)) : undefined;
}

/** The statements of a module or block; any other node has none. */
function statementsOf(node: DeclNode): readonly DeclNode[] {
  return Module.is(node) ? Module.statements(node) : Block.is(node) ? Block.statements(node) : [];
}

function declarationAt(
  index: DeclIndex,
  path: string,
  name: string,
):
  | {
      readonly declaration: DeclNode;
      readonly path: string;
      readonly identity: string;
    }
  | undefined {
  const local = index.locals.get(path)?.get(name);
  if (local !== undefined) {
    const record = index.decls.get(local);
    return record === undefined
      ? undefined
      : {
          declaration: record.declaration,
          path: record.ownerPath,
          identity: captureTargetCanonicalKey(local),
        };
  }
  const imported = index.imports.get(path)?.get(name);
  if (imported !== undefined) {
    const record = index.decls.get(imported);
    return record === undefined
      ? undefined
      : {
          declaration: record.declaration,
          path: record.ownerPath,
          identity: captureTargetCanonicalKey(imported),
        };
  }
  return undefined;
}

type EffectScope = ReadonlySet<string>;

/**
 * Parameters and body of a function-like node, inline server functions included
 * (`FunctionLike` includes `InlineServerFunction`; the guard keeps it reached either way).
 */
function functionParts(
  node: DeclNode,
): { readonly params: DeclNode; readonly body: DeclNode } | undefined {
  if (InlineServerFunction.is(node)) {
    return { params: InlineServerFunction.params(node), body: InlineServerFunction.body(node) };
  }
  if (FunctionLike.is(node)) {
    return { params: FunctionLike.params(node), body: FunctionLike.body(node) };
  }
  return undefined;
}

function parameterScope(declaration: DeclNode): EffectScope {
  const scope = new Set<string>();
  const paramList = functionParts(declaration)?.params;
  const parameters =
    paramList !== undefined && ParamList.is(paramList) ? ParamList.params(paramList) : [];
  for (const parameter of parameters) {
    for (const name of paramBindingNamesOf(parameter)) {
      scope.add(name);
    }
  }
  return scope;
}

function functionEffectScope(declaration: DeclNode): EffectScope {
  const scope = new Set(parameterScope(declaration));
  if (FunctionExpr.is(declaration)) {
    const selfName = FunctionExpr.name(declaration);
    if (selfName !== undefined) scope.add(selfName);
  }
  return scope;
}

function statementScope(statements: readonly DeclNode[]): EffectScope {
  const scope = new Set<string>();
  for (const statement of statements) {
    if (Object.prototype.hasOwnProperty.call(HOIST_EXCLUSIONS, statement.kind)) {
      continue;
    }
    for (const name of declarationLocalNames(statement)) {
      scope.add(name);
    }
  }
  return scope;
}

function blockScope(block: DeclNode): EffectScope {
  return statementScope(statementsOf(block));
}

function switchStatements(node: DeclNode): readonly DeclNode[] {
  if (!SwitchStmt.is(node)) return [];
  return SwitchStmt.clauses(node).flatMap((clause) =>
    Case.is(clause)
      ? Case.statements(clause)
      : Default.is(clause)
        ? Default.statements(clause)
        : [],
  );
}

const MISSING_DECL_NODE: DeclNode = Object.freeze({ kind: "Missing", atoms: [], children: [] });

/** Effect-equivalent ordinary expression for one canonical optional chain. */
function optionalChainEffectExpression(node: DeclNode): DeclNode | null {
  if (!OptionalChain.is(node) || OptionalChain.segmentCount(node) < 1) return null;
  let expression: DeclNode = OptionalChain.base(node);
  for (let at = 0; at < OptionalChain.segmentCount(node); at += 1) {
    const segment: DeclNode = OptionalChain.segment(node, at);
    const mode = ChainSegment.is(segment) ? ChainSegment.mode(segment) : undefined;
    if (mode !== OPTIONAL_CHAIN_ATOM && mode !== CONTINUOUS_CHAIN_ATOM) {
      return null;
    }
    if (ChainMember.is(segment)) {
      expression = {
        ...segment,
        kind: "Member",
        atoms: [ChainMember.name(segment)],
        children: [expression],
      };
      continue;
    }
    if (ChainIndex.is(segment)) {
      expression = {
        ...segment,
        kind: "Index",
        atoms: [],
        children: [expression, ChainIndex.index(segment)],
      };
      continue;
    }
    if (ChainCall.is(segment)) {
      // `Call` is `[callee, TypeArgs|Missing, ...args]`; ChainCall is `[TypeArgs|Missing, ...args]`.
      // Every argument stays an argument, so the closed effect envelope walks each one.
      expression = {
        ...segment,
        kind: "Call",
        atoms: [],
        children: [
          expression,
          ChainCall.typeArgList(segment) ?? MISSING_DECL_NODE,
          ...ChainCall.args(segment),
        ],
      };
      continue;
    }
    return null;
  }
  return expression;
}

interface ImportedDbChain {
  /**
   * Statically known member names, with null for a computed index. Keeping the
   * unknown segment in the chain makes intent classification total without
   * pretending a computed address is an admitted static slice.
   */
  readonly members: readonly (string | null)[];
  /**
   * Indices into `members` that are CALLED rather than merely accessed. The
   * first invoked member is a native Drizzle root method (`select`, `execute`,
   * `$with`); later invoked members are fluent tails.
   */
  readonly invoked: readonly number[];
}

/** Recognize one exact native Drizzle import (including its local alias). */
function importedDbChain(
  node: DeclNode,
  local: string,
  namespaceExport?: string,
): ImportedDbChain | null {
  const visit = (
    current: DeclNode,
  ): {
    readonly members: (string | null)[];
    readonly invoked: number[];
  } | null => {
    if (Ident.is(current) && Ident.name(current) === local) {
      return { members: [], invoked: [] };
    }
    if (Member.is(current)) {
      const chain = visit(Member.object(current));
      if (chain === null) return null;
      chain.members.push(Member.name(current));
      return chain;
    }
    if (Index.is(current)) {
      const chain = visit(Index.object(current));
      if (chain === null) return null;
      chain.members.push(staticStringValue(Index.index(current)) ?? null);
      return chain;
    }
    // Split kind: CollectionDecl cannot reach here (module-level declaration; this reads calls
    // inside function bodies and query sources).
    if (Call.is(current)) {
      const chain = visit(Call.callee(current));
      if (chain === null) return null;
      if (chain.members.length > 0) {
        chain.invoked.push(chain.members.length - 1);
      }
      return chain;
    }
    return null;
  };

  const chain = visit(node);
  if (chain === null || chain.members.length === 0) return null;
  if (namespaceExport !== undefined) {
    if (chain.members[0] !== namespaceExport || chain.invoked.includes(0)) {
      return null;
    }
    chain.members.shift();
    for (let index = 0; index < chain.invoked.length; index += 1) {
      chain.invoked[index] = chain.invoked[index]! - 1;
    }
  }
  return chain.members.length === 0
    ? null
    : {
        members: Object.freeze(chain.members),
        invoked: Object.freeze(chain.invoked),
      };
}

/** Apply the observational server-query envelope to an inline or named source. */
export function querySourceEffectReason(
  source: DeclNode,
  imports: ServerOperationAdmissionFile["imports"] = [],
): string | null {
  const dbImports = imports.flatMap((binding) =>
    binding.specifier === "karst/db" && (binding.imported === "drizzle" || binding.imported === "*")
      ? [
          {
            local: binding.local,
            ...(binding.imported === "*" ? { namespaceExport: "drizzle" } : {}),
          },
        ]
      : [],
  );
  const collectionImports = imports.filter(
    (binding) =>
      binding.specifier === "karst/db" &&
      (COLLECTION_READ_METHODS.has(binding.imported) || binding.imported === "*"),
  );
  const scopes: EffectScope[] = [];
  const isBound = (name: string): boolean => scopes.some((scope) => scope.has(name));

  // Binding names are inert; parameter and nested pattern defaults execute.
  const walkBindingDefaultList = (nodes: readonly DeclNode[]): string | null => {
    for (const child of nodes) {
      const reason = walkBindingDefaults(child);
      if (reason !== null) return reason;
    }
    return null;
  };

  const walkTargetAndDefault = (target: DeclNode, init: DeclNode | undefined): string | null => {
    const nested = walkBindingDefaults(target);
    if (nested !== null) return nested;
    return init === undefined ? null : walk(init);
  };

  // Split forms (Param/PatternParam, PatternProp/PatternDefault) dispatch before the kind tests.
  const walkBindingDefaults = (node: DeclNode): string | null => {
    if (Param.is(node)) {
      const init = Param.default(node);
      return init === undefined ? null : walk(init);
    }
    if (PatternParam.is(node)) {
      return walkTargetAndDefault(PatternParam.pattern(node), PatternParam.default(node));
    }
    if (PatternProp.is(node)) {
      return walkTargetAndDefault(PatternProp.target(node), PatternProp.default(node));
    }
    if (PatternDefault.is(node)) {
      return walkTargetAndDefault(PatternDefault.target(node), PatternDefault.default(node));
    }
    if (ParamList.is(node)) return walkBindingDefaultList(ParamList.params(node));
    if (ArrayPattern.is(node)) return walkBindingDefaultList(ArrayPattern.elements(node));
    if (ObjectPattern.is(node)) return walkBindingDefaultList(ObjectPattern.properties(node));
    return null;
  };

  const walkFunctionLike = (fn: DeclNode, scope: EffectScope): string | null => {
    const parts = functionParts(fn);
    if (parts === undefined) return null;
    scopes.push(scope);
    const paramReason = walkBindingDefaults(parts.params);
    if (paramReason !== null) {
      scopes.pop();
      return paramReason;
    }
    const reason = walk(parts.body);
    scopes.pop();
    return reason;
  };

  const walk = (node: DeclNode): string | null => {
    if (node.kind === "TypeAnn") {
      return null;
    }
    if (
      Param.is(node) ||
      PatternParam.is(node) ||
      PatternProp.is(node) ||
      PatternDefault.is(node) ||
      node.kind === "ParamList" ||
      node.kind === "ArrayPattern" ||
      node.kind === "ObjectPattern" ||
      node.kind === "RestElement"
    ) {
      return walkBindingDefaults(node);
    }
    if (VarDecl.is(node)) {
      const bindingReason = walkBindingDefaults(VarDecl.target(node));
      if (bindingReason !== null) return bindingReason;
      const initializer = VarDecl.init(node);
      return initializer === undefined ? null : walk(initializer);
    }
    if (InlineServerFunction.is(node) || FunctionLike.is(node)) {
      return walkFunctionLike(node, functionEffectScope(node));
    }
    if (Block.is(node)) {
      scopes.push(blockScope(node));
      for (const statement of Block.statements(node)) {
        const reason = walk(statement);
        if (reason !== null) {
          scopes.pop();
          return reason;
        }
      }
      scopes.pop();
      return null;
    }
    if (Try.is(node)) {
      const bodyReason = walk(Try.block(node));
      if (bodyReason !== null) return bodyReason;
      const catchBlock = Try.catchBlock(node);
      if (catchBlock !== undefined) {
        const binding = Try.catchBinding(node);
        // Catch names shadow only the catch path, including pattern defaults.
        scopes.push(new Set(binding === undefined ? [] : bindingNames(binding)));
        try {
          const bindingReason = binding === undefined ? null : walkBindingDefaults(binding);
          if (bindingReason !== null) return bindingReason;
          const catchReason = walk(catchBlock);
          if (catchReason !== null) return catchReason;
        } finally {
          scopes.pop();
        }
      }
      const finallyBlock = Try.finallyBlock(node);
      return finallyBlock === undefined ? null : walk(finallyBlock);
    }
    if (SwitchStmt.is(node)) {
      const discriminantReason = walk(SwitchStmt.discriminant(node));
      if (discriminantReason !== null) return discriminantReason;
      const clauses = SwitchStmt.clauses(node);
      if (clauses.some((clause) => !Case.is(clause) && !Default.is(clause))) {
        return "switch statement has a malformed clause in the closed effect envelope";
      }
      scopes.push(statementScope(switchStatements(node)));
      for (const clause of clauses) {
        const children: readonly DeclNode[] = Case.is(clause)
          ? [Case.test(clause), ...Case.statements(clause)]
          : Default.is(clause)
            ? Default.statements(clause)
            : [];
        for (const child of children) {
          const reason = walk(child);
          if (reason !== null) {
            scopes.pop();
            return reason;
          }
        }
      }
      scopes.pop();
      return null;
    }
    if (For.is(node)) {
      // Every initializer declaration belongs to the same loop scope.
      scopes.push(statementScope(For.initDeclarations(node)));
      const parts = [
        ...For.initDeclarations(node),
        For.initExpression(node),
        For.test(node),
        For.update(node),
        For.body(node),
      ];
      for (const child of parts) {
        if (child === undefined) continue;
        const reason = walk(child);
        if (reason !== null) {
          scopes.pop();
          return reason;
        }
      }
      scopes.pop();
      return null;
    }
    if (ForOf.is(node)) {
      const iterableReason = walk(ForOf.iterable(node));
      if (iterableReason !== null) return iterableReason;
      const loopBinding = ForOf.target(node);
      const bindingReason = walkBindingDefaults(loopBinding);
      if (bindingReason !== null) return bindingReason;
      // Only an `Ident` binder names one loop local here; a pattern binds none in this scope.
      const loopName = Ident.is(loopBinding) ? Ident.name(loopBinding) : undefined;
      scopes.push(new Set(loopName === undefined ? [] : [loopName]));
      const reason = walk(ForOf.body(node));
      scopes.pop();
      return reason;
    }
    if (node.kind === "OptionalChain") {
      const expression = optionalChainEffectExpression(node);
      return expression === null
        ? "optional chain has no exact call classification in the closed effect envelope"
        : walk(expression);
    }
    if (Assign.is(node) || Update.is(node)) {
      return "assignment is outside the closed browser query envelope";
    }
    if (Call.is(node)) {
      const callee = Call.callee(node);
      const dbChain =
        dbImports
          .filter((binding) => !isBound(binding.local))
          .map((binding) => importedDbChain(node, binding.local, binding.namespaceExport))
          .find((chain) => chain !== null) ?? null;
      const collectionRead = collectionImports.some((binding) => {
        if (isBound(binding.local)) return false;
        if (binding.imported === "*") {
          if (!Member.is(callee)) return false;
          const object = Member.object(callee);
          return (
            Ident.is(object) &&
            Ident.name(object) === binding.local &&
            COLLECTION_READ_METHODS.has(Member.name(callee))
          );
        }
        return Ident.is(callee) && Ident.name(callee) === binding.local;
      });
      if (collectionRead) {
        for (const argument of Call.args(node)) {
          const reason = walk(argument);
          if (reason !== null) return reason;
        }
        return null;
      }
      const firstInvoked = dbChain?.invoked[0];
      if (
        firstInvoked !== undefined &&
        dbChain?.members[firstInvoked] !== undefined &&
        DB_OBSERVATIONAL_ROOT_METHODS.has(dbChain.members[firstInvoked]!)
      ) {
        // Query admission owns exact DB/table/order identity for this one
        // query-only source and replaces the body with a closed vehicle. It
        // therefore owns the complete chain, including every argument: an
        // entity/column reference is not transport data under this effect
        // walker, while a dynamic/effectful argument is rejected by that
        // exact parser before any body can execute.
        return null;
      }
      if (rootName(callee) === "db") {
        return failServerOperation(
          "db mutation capability is outside the closed browser query envelope",
          { callSite: staticMemberName(callee) ?? "db" },
        );
      }
      return Ident.is(callee)
        ? `callable ${Ident.name(callee)} is outside the closed observational query envelope`
        : "member-call capability is outside the closed V0.1 effect envelope";
    }
    if (Ident.is(node)) {
      const name = Ident.name(node);
      return isBound(name)
        ? null
        : `free binding ${name} is outside the closed observational query envelope`;
    }
    // Generic descent over every runtime child (runtime-analysis walker): nothing below a
    // type edge executes. `Missing` children and `AttrList` are walked and inert.
    for (let at = 0; at < childCount(node); at += 1) {
      if (!isRuntimeChild(node, at)) continue;
      const reason = walk(childAt(node, at));
      if (reason !== null) return reason;
    }
    return null;
  };
  return walk(source);
}

function validateServerFunctions(
  files: readonly ServerOperationAdmissionFile[],
  additionalQueryRoots: ServerOperationQueryRootsV1,
): void {
  for (const file of files) {
    for (const declaration of moduleStatements(file.module)) {
      const localName = declarationLocalNames(declaration)[0];
      const key = `${file.path}\0${localName}`;
      const selectedCompiled =
        localName !== undefined &&
        ((declaration.kind === "FuncDecl" && isServerTierFunction(declaration)) ||
          isServerModuleExport(declaration)) &&
        additionalQueryRoots.named.has(key);
      const inline = InlineServerFunction.is(declaration);
      if (!inline && !InlineServerCallableDecl.is(declaration) && !selectedCompiled) continue;
      const name =
        localName ??
        (inline
          ? INLINE_SERVER_FUNCTION_NAME
          : InlineServerCallableDecl.is(declaration)
            ? InlineServerCallableDecl.name(declaration)
            : "<anonymous>");
      const location = { declaration: name };
      const transport = reifyServerFunctionTransport(declaration);
      if (transport === null) {
        failServerOperation(
          "an evaluated module export requires an explicit supported function type",
          location,
        );
      }
      if (
        functionParts(declaration) === undefined &&
        !(VarDecl.is(declaration) && VarDecl.init(declaration) !== undefined)
      ) {
        failServerOperation("server function requires an executable body", location);
      }
    }
  }
}

const DB_OBSERVATIONAL_ROOT_METHODS: ReadonlySet<string> = new Set([
  "$with",
  "select",
  "selectDistinct",
  "selectDistinctOn",
  "with",
]);

interface CollectionPlacementRoot {
  readonly local: string;
  readonly imported: string;
  readonly specifier: string;
}

/** A schema declaration may call collection at module evaluation; its result is inert. */
function isCollectionDeclarationUse(
  node: NormNode,
  ancestors: readonly NormNode[],
  root: CollectionPlacementRoot,
): boolean {
  if (root.specifier !== "karst/db" || node.kind !== "Ident") return false;
  const parent = ancestors.at(-1);
  // Split kind: CollectionDecl cannot reach here (it has no callee to be an import local).
  if (root.imported === "collection") {
    return parent !== undefined && Call.is(parent) && Call.callee(parent) === node;
  }
  if (
    root.imported !== "*" ||
    parent === undefined ||
    !Member.is(parent) ||
    Member.name(parent) !== "collection" ||
    Member.object(parent) !== node
  )
    return false;
  const call = ancestors.at(-2);
  return call !== undefined && Call.is(call) && Call.callee(call) === parent;
}

/** Whether `node` is in the heritage (`extends` operand) of the top-level class `top`. */
function inClassHeritage(node: DeclNode, top: DeclNode, ancestors: readonly DeclNode[]): boolean {
  const heritage = ClassDecl.is(top) ? ClassDecl.heritage(top) : undefined;
  return heritage !== undefined && (node === heritage || ancestors.includes(heritage));
}

/**
 * Whether top-level statement `top` is a `const` bound to one arrow or function expression
 * (`const check = async () => { ... }`). It is no helper: its body is client reach, since the
 * client projection ships every declaration no server code reaches, and an uncalled `const`
 * reaching a helper is how client code is written. Ownership tracks who reaches it only so a
 * `karst/db` refusal in it can say to declare it as a function (`dbPlacementRefusal`).
 */
function boundFunction(top: DeclNode): boolean {
  if (!VarDecl.is(top) || VarDecl.declKind(top) !== "const" || !Ident.is(VarDecl.target(top)))
    return false;
  const value = VarDecl.init(top);
  return value !== undefined && (Arrow.is(value) || FunctionExpr.is(value));
}

/**
 * The `export` and `async` that the function declaration replacing `boundFunction` `top` keeps.
 * Refusal path only.
 */
function boundForm(top: DeclNode): BoundFormV1 {
  const value = VarDecl.is(top) ? VarDecl.init(top) : undefined;
  const async =
    value !== undefined &&
    (Arrow.is(value)
      ? Arrow.async(value)
      : FunctionExpr.is(value) && FunctionExpr.flavor(value).startsWith("async"));
  return { exported: top.exported === true, async };
}

interface BoundFormV1 {
  readonly exported: boolean;
  readonly async: boolean;
}

/**
 * Whether `node` in top-level statement `top` runs only when `top` is called or used: anywhere in
 * a function declaration that is not a server placement root, or in a class member other than a
 * static field initializer. A class's heritage and static field initializers run when the class is
 * declared, at module evaluation.
 */
function inHelperBody(node: DeclNode, top: DeclNode, ancestors: readonly DeclNode[]): boolean {
  if (FuncDecl.is(top)) return !isServerPlacementRoot(top);
  return (
    ClassDecl.is(top) &&
    !inClassHeritage(node, top, ancestors) &&
    !ancestors.some((ancestor) => ClassField.is(ancestor) && ClassField.static(ancestor))
  );
}

/**
 * Whether a static field initializer of class `top` reads `this` or `super`: it runs the class's
 * or its base's member bodies at module evaluation (`static rows = this.list()`).
 */
function staticInitializerRunsMembers(top: DeclNode): boolean {
  if (!ClassDecl.is(top)) return false;
  const runs = (node: DeclNode): boolean =>
    This.is(node) || Super.is(node) || someRuntimeChild(node, runs);
  return ClassDecl.members(top).some(
    (member) => ClassField.is(member) && ClassField.static(member) && runs(member),
  );
}

/**
 * Server ownership of top-level functions and classes, and who reaches a `const`-bound function
 * (`boundFunction`). `helpers` are the functions and classes
 * reached only from server function bodies or HTTP handlers: the placement ownership
 * the `karst/db` placement check admits (KST_SERVER_FUNCTION_INVALID). A class is one helper under its name:
 * every value reference reaches it (`new C`, `C.m()`, `x instanceof C`, `<C.View />`), and its
 * members' references are its own. A bare-name heritage (`extends C`) reaches its base as a member
 * body does: the base runs only when the class is used. A member-path heritage
 * (`extends C.Inner`) reads `C` at module evaluation, and a static field initializer that reads
 * `this` or `super` runs member bodies there: both are client reach.
 * `handlerReach` maps every function an HTTP handler reaches, the handlers included, to its
 * declaring module: whatever else also reaches them, they run in a handler.
 */
interface ServerHelperOwnershipV1 {
  readonly helpers: ReadonlySet<string>;
  /** The functions and classes client code reaches, module evaluation included. */
  readonly clientReach: ReadonlySet<string>;
  readonly handlerReach: HttpEntryRootsV1;
  /** Route files holding a handler and the modules declaring one: their module scope runs on the server. */
  readonly handlerFiles: ReadonlySet<string>;
}

/**
 * Where a read in a top-level statement runs: in a server body; `deferred`, only when the
 * statement's declaration is used (a helper body, {@link inHelperBody}, or a class's bare-name
 * heritage); or `evaluated`, at module evaluation.
 */
type ReachPlaceV1 = "server-body" | "deferred" | "evaluated";

/**
 * The module-local part of one top-level statement's reach in {@link serverHelperOwnership}: what
 * it reads and from where. Which declaration a name reaches is the project's, joined per call.
 */
interface StatementReachV1 {
  /** The statement's declared name, when it declares one. */
  readonly name: string | undefined;
  /** Each reference, then each JSX component tag root, in order, with its place. */
  readonly reaches: readonly (readonly [name: string, place: ReachPlaceV1])[];
  /** A static field initializer reads `this` or `super` ({@link staticInitializerRunsMembers}). */
  readonly staticInitializerRunsMembers: boolean;
  /** Each literal `import()` specifier, with its place. */
  readonly dynamicImports: readonly (readonly [specifier: string, place: ReachPlaceV1])[];
}

/** {@link statementReachesOf} of each immutable module ({@link isImmutableNfNode}). */
const statementReaches = new WeakMap<DeclNode, readonly StatementReachV1[]>();

function reachPlace(
  occurrence: DeclNode,
  top: DeclNode,
  ancestors: readonly DeclNode[],
): ReachPlaceV1 {
  if (inOwnedServerBody(occurrence, top, ancestors)) return "server-body";
  return inHelperBody(occurrence, top, ancestors) ||
    (ClassDecl.is(top) && Ident.is(occurrence) && occurrence === ClassDecl.heritage(top))
    ? "deferred"
    : "evaluated";
}

/** The reach of each top-level statement of `module`; derived once per immutable module. */
function statementReachesOf(module: DeclNode): readonly StatementReachV1[] {
  const cached = statementReaches.get(module);
  if (cached !== undefined) return cached;
  workCount("nf.server-placement.reach-modules-derived");
  const statements = moduleStatements(module).map((top): StatementReachV1 => {
    const reaches: (readonly [string, ReachPlaceV1])[] = [];
    for (const reference of declarationReferences(top, { mode: "construction" })) {
      const ancestors: DeclNode[] = [];
      let occurrence = top;
      for (const slot of reference.occurrencePath) {
        ancestors.push(occurrence);
        occurrence = childAt(occurrence, slot);
      }
      reaches.push([reference.name, reachPlace(occurrence, top, ancestors)]);
    }
    // A JSX component tag reads its root binding (`<Repo.View />` reads `Repo`).
    forEachComponentTagRoot(top, (root, occurrence, ancestors) =>
      reaches.push([root, reachPlace(occurrence, top, ancestors)]),
    );
    const dynamicImports: (readonly [string, ReachPlaceV1])[] = [];
    forEachDynamicImport(module, top, (specifier, occurrence, ancestors) =>
      dynamicImports.push([specifier, reachPlace(occurrence, top, ancestors)]),
    );
    return {
      name: declarationLocalNames(top)[0],
      reaches,
      staticInitializerRunsMembers: staticInitializerRunsMembers(top),
      dynamicImports,
    };
  });
  if (isImmutableNfNode(module)) statementReaches.set(module, statements);
  return statements;
}

/**
 * Resolve private helper ownership from the same canonical declarations used by
 * capture admission. A server reference does not make a shared client helper
 * server-owned: both reachability sets are closed independently. Marked server
 * bodies form a boundary; referring to a server entry from the client does not
 * make that entry's private implementation client code.
 */
function serverHelperOwnership(
  files: readonly ServerOperationAdmissionFile[],
  index: DeclIndex,
  { roots: httpEntryRoots, files: handlerFiles }: HttpEntryRootSetV1 = EMPTY_HTTP_ENTRY_ROOT_SET,
): ServerHelperOwnershipV1 {
  const edges = new Map<string, Set<string>>();
  const paths = new Map<string, string>(httpEntryRoots);
  // A route file's HTTP handler is a server entry root: it and the helpers
  // only it reaches are server-owned, unless client code also reaches them.
  const server = new Set<string>(httpEntryRoots.keys());
  const nonserver = new Set<string>();
  const byPath = new Map(files.map((file) => [file.path, file.module]));
  const known = projectPathSet(files);
  for (const file of files) {
    for (const statement of statementReachesOf(file.module)) {
      const owner =
        statement.name === undefined ? undefined : declarationAt(index, file.path, statement.name);
      // A read from `place` in this statement reaches the function `targetName` of module `path`.
      const reach = (path: string, targetName: string, place: ReachPlaceV1): void => {
        const target = declarationAt(index, path, targetName);
        if (
          target === undefined ||
          !(
            FuncDecl.is(target.declaration) ||
            ClassDecl.is(target.declaration) ||
            boundFunction(target.declaration)
          ) ||
          isServerPlacementRoot(target.declaration)
        )
          return;
        paths.set(target.identity, target.path);
        if (place === "server-body") {
          server.add(target.identity);
        } else if (owner !== undefined && place === "deferred") {
          let outgoing = edges.get(owner.identity);
          if (outgoing === undefined) edges.set(owner.identity, (outgoing = new Set()));
          outgoing.add(target.identity);
        } else {
          nonserver.add(target.identity);
        }
      };
      for (const [name, place] of statement.reaches) reach(file.path, name, place);
      if (owner !== undefined && statement.staticInitializerRunsMembers) {
        paths.set(owner.identity, owner.path);
        nonserver.add(owner.identity);
      }
      // `import("./m")` reads every export of `m`, so it reaches each exported function.
      for (const [specifier, place] of statement.dynamicImports) {
        const target = resolveSpecifier(file.path, specifier, known);
        const module = target === null ? undefined : byPath.get(target);
        if (module === undefined) continue;
        for (const exported of exportedValueNames(module)) reach(target!, exported, place);
      }
    }
  }
  const close = (roots: Set<string>): void => {
    const pending = [...roots];
    for (let cursor = 0; cursor < pending.length; cursor += 1) {
      for (const target of edges.get(pending[cursor]!) ?? []) {
        if (roots.has(target)) continue;
        roots.add(target);
        pending.push(target);
      }
    }
  };
  const handlers = new Set<string>(httpEntryRoots.keys());
  close(server);
  close(nonserver);
  close(handlers);
  return Object.freeze({
    helpers: new Set([...server].filter((identity) => !nonserver.has(identity))),
    clientReach: nonserver,
    handlerReach:
      handlers.size === 0
        ? EMPTY_HTTP_ENTRY_ROOTS
        : new Map([...handlers].map((identity) => [identity, paths.get(identity)!] as const)),
    handlerFiles,
  });
}

/**
 * The root binding of each JSX component tag under `top` (a member tag or a capitalized one), with
 * its element and the element's ancestors from `top`.
 */
function forEachComponentTagRoot(
  top: DeclNode,
  visit: (root: string, occurrence: DeclNode, ancestors: readonly DeclNode[]) => void,
): void {
  const ancestors: DeclNode[] = [];
  const walk = (node: DeclNode): void => {
    if (Element.is(node)) {
      const tag = Element.tag(node);
      const root = tag.split(".")[0]!;
      if (tag.includes(".") || /^[A-Z]/u.test(root)) visit(root, node, ancestors);
    }
    ancestors.push(node);
    forEachRuntimeChild(node as NormNode, walk);
    ancestors.pop();
  };
  walk(top);
}

/**
 * Each `import()` under `top`, a statement of `module` or `module` itself, with a constant
 * specifier (`constantImportSpecifierV1`), with its ancestors from `top`.
 */
function forEachDynamicImport(
  module: DeclNode,
  top: DeclNode,
  visit: (specifier: string, occurrence: DeclNode, ancestors: readonly DeclNode[]) => void,
): void {
  const ancestors: DeclNode[] = [];
  const walk = (node: DeclNode): void => {
    if (DynamicImport.is(node)) {
      const specifier = constantImportSpecifierV1(module, node);
      if (specifier !== undefined) visit(specifier, node, ancestors);
    }
    ancestors.push(node);
    forEachRuntimeChild(node as NormNode, walk);
    ancestors.pop();
  };
  walk(top);
}

/** The value names `module` exports: its exported declarations and its value re-exports. */
function exportedValueNames(module: DeclNode): readonly string[] {
  const names: string[] = [];
  for (const statement of moduleStatements(module)) {
    if (statement.exported !== true) continue;
    if (ImportDecl.is(statement)) {
      for (let binding = 0; binding < ImportDecl.bindingCount(statement); binding += 1) {
        if (ImportDecl.bindingMode(statement, binding) === "value")
          names.push(ImportDecl.bindingLocal(statement, binding));
      }
    } else {
      names.push(...declarationLocalNames(statement));
    }
  }
  return names;
}

/** HTTP handler roots: declaration identity to its declaring module path. */
type HttpEntryRootsV1 = ReadonlyMap<string, string>;

const EMPTY_HTTP_ENTRY_ROOTS: HttpEntryRootsV1 = new Map();

/** The handler roots and the files that hold them (route files and declaring modules). */
interface HttpEntryRootSetV1 {
  readonly roots: HttpEntryRootsV1;
  readonly files: ReadonlySet<string>;
}

const EMPTY_HTTP_ENTRY_ROOT_SET: HttpEntryRootSetV1 = Object.freeze({
  roots: EMPTY_HTTP_ENTRY_ROOTS,
  files: new Set<string>(),
});

/**
 * The HTTP handlers of route files: the top-level non-`"use server"`
 * function that a module under `routing.directory` exports under an HTTP method name, declared
 * there or reached through re-export hops, as the route inventory resolves it
 * (`native-facts-file-routes.ts`). They are server entry roots, so the database and other
 * server-only imports are admitted in their bodies. Without a routing configuration no module is
 * a route file.
 */
function httpEntryRootsOf(
  files: readonly ServerOperationAdmissionFile[],
  index: DeclIndex,
  routing: RoutingConfigurationV1 | undefined,
): HttpEntryRootSetV1 {
  if (routing === undefined) return EMPTY_HTTP_ENTRY_ROOT_SET;
  const roots = new Map<string, string>();
  const rootFiles = new Set<string>();
  const byPath = new Map(files.map((file) => [file.path, file.module]));
  const project = { moduleAt: (path: string) => byPath.get(path) };
  const cache = resolutionCacheV1();
  for (const file of files) {
    if (!file.path.startsWith(`${routing.directory}/`)) continue;
    const exported = new Set(exportedValueNames(file.module));
    for (const method of HTTP_METHOD_EXPORT_NAMES) {
      if (!exported.has(method)) continue;
      const value = resolveExportV1(project, file.path, method, {
        cache,
        ownInitializer: true,
      }).value;
      if (
        value.kind !== "node" ||
        value.occurrence.length !== 1 ||
        !FuncDecl.is(value.node) ||
        isServerTierFunction(value.node)
      )
        continue;
      const handler = declarationAt(index, value.path, FuncDecl.name(value.node));
      if (handler !== undefined && FuncDecl.is(handler.declaration)) {
        roots.set(handler.identity, handler.path);
        rootFiles.add(file.path).add(handler.path);
      }
    }
  }
  return roots.size === 0 ? EMPTY_HTTP_ENTRY_ROOT_SET : Object.freeze({ roots, files: rootFiles });
}

/**
 * Whether top-level function `name` of module `path` is a helper reached only from server
 * function bodies or HTTP handlers: the placement ownership the `karst/db` check
 * admits (KST_SERVER_FUNCTION_INVALID).
 */
export function serverOnlyHelperOfV1(
  files: readonly ServerOperationAdmissionFile[],
  index: DeclIndex,
  routing?: RoutingConfigurationV1,
): (path: string, name: string) => boolean {
  const { helpers } = serverHelperOwnership(files, index, httpEntryRootsOf(files, index, routing));
  return (path, name) => {
    const helper = declarationAt(index, path, name);
    return helper !== undefined && helpers.has(helper.identity);
  };
}

/**
 * The name of the top-level function or class of `module` whose helper body ({@link inHelperBody})
 * holds the node at `occurrence`, a child-slot path from the module root; undefined elsewhere.
 * {@link serverOnlyHelperOfV1} answers whether only server code reaches that helper.
 */
export function helperDeclarationAtV1(
  module: DeclNode,
  occurrence: readonly number[],
): string | undefined {
  const ancestors: DeclNode[] = [];
  let node = module;
  for (const slot of occurrence) {
    ancestors.push(node);
    node = childAt(node, slot);
  }
  const top = occurrence.length === 0 ? undefined : (ancestors[1] ?? node);
  return top !== undefined && inHelperBody(node, top, ancestors)
    ? declarationLocalNames(top)[0]
    : undefined;
}

/** The `karst/db` and `karst/db/schema` imports of `file` whose placement KST_SERVER_FUNCTION_INVALID checks. */
function dbPlacementRoots(file: ServerOperationAdmissionFile): readonly CollectionPlacementRoot[] {
  return (file.imports ?? []).flatMap((binding) =>
    (binding.specifier === "karst/db" &&
      (binding.imported === "*" ||
        binding.imported === "collection" ||
        binding.imported === "drizzle" ||
        COLLECTION_OPERATION_METHODS.has(binding.imported))) ||
    binding.specifier === "karst/db/schema"
      ? [{ local: binding.local, imported: binding.imported, specifier: binding.specifier }]
      : [],
  );
}

type ServerBodyCapabilityCanonical = "Storage" | "currentUser" | "asSystem";

function isServerPlacementRoot(node: DeclNode): boolean {
  return (
    InlineServerFunction.is(node) ||
    InlineServerCallableDecl.is(node) ||
    (FuncDecl.is(node) && isServerTierFunction(node))
  );
}

/** Runtime-analysis walker: a server placement root among the module's runtime nodes. */
function moduleContainsServerTier(module: DeclNode): boolean {
  const visit = (node: DeclNode): boolean =>
    isServerPlacementRoot(node) || someRuntimeChild(node, visit);
  return visit(module);
}

function serverPlacementRootOf(
  topLevel: DeclNode,
  ancestors: readonly DeclNode[],
): DeclNode | undefined {
  if (isServerPlacementRoot(topLevel)) return topLevel;
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const ancestor = ancestors[i];
    if (ancestor !== undefined && isServerPlacementRoot(ancestor)) {
      return ancestor;
    }
  }
  return undefined;
}

/**
 * Capability placement admits executable statements inside a server body.
 * Module initializers and the function's own parameter defaults are outside
 * that body.
 */
function inOwnedServerBody(
  node: DeclNode,
  topLevel: DeclNode,
  ancestors: readonly DeclNode[],
): boolean {
  const root = serverPlacementRootOf(topLevel, ancestors);
  if (root === undefined) return false;
  const body = functionParts(root)?.body;
  return body !== undefined && (node === body || ancestors.includes(body));
}

function storageAndAuthPlacementRoots(file: ServerOperationAdmissionFile): readonly {
  readonly local: string;
  readonly canonical: ServerBodyCapabilityCanonical;
}[] {
  const roots: {
    readonly local: string;
    readonly canonical: ServerBodyCapabilityCanonical;
  }[] = [];
  for (const binding of file.imports ?? []) {
    if (
      binding.specifier === "karst/storage" &&
      (binding.imported === "Storage" || binding.imported === "*")
    ) {
      roots.push({ local: binding.local, canonical: "Storage" });
    } else if (
      binding.specifier === "karst/auth" &&
      (binding.imported === "currentUser" || binding.imported === "*")
    ) {
      roots.push({ local: binding.local, canonical: "currentUser" });
    } else if (binding.specifier === "karst/auth" && binding.imported === "asSystem") {
      roots.push({ local: binding.local, canonical: "asSystem" });
    }
  }
  return roots;
}

/**
 * Server-bearing files and `handlerFiles` plus every project module they load, directly or
 * transitively: the routed module of each value binding, the target of each
 * project `SideEffectImport` and re-export, and each literal `import()` target. A client helper
 * evaluated because a server module loaded it is not a client-only module for this rule.
 */
function serverImportOwnerPaths(
  files: readonly ServerOperationAdmissionFile[],
  handlerFiles: ReadonlySet<string>,
): ReadonlySet<string> {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const knownPaths = projectPathSet(files);
  const owners = new Set<string>();
  const stack: string[] = [];
  const visit = (target: string | null): void => {
    if (target === null || !byPath.has(target) || owners.has(target)) return;
    owners.add(target);
    stack.push(target);
  };
  // Each module's loads, derived once in this call when the module is not immutable.
  const loadsAt = new Map<string, ModuleLoadsV1>();
  for (const file of files) {
    const loads = moduleLoadsOf(file.module);
    loadsAt.set(file.path, loads);
    // The handler executor imports whole route modules, mixed ones included.
    if (loads.containsServerTier || handlerFiles.has(file.path)) visit(file.path);
  }
  while (stack.length > 0) {
    const path = stack.pop()!;
    const file = byPath.get(path)!;
    // A value binding evaluates its routed declaring module; `import "./m"` evaluates `m`.
    for (const binding of file.imports ?? [])
      visit(resolveSpecifier(path, binding.specifier, knownPaths));
    const loads = loadsAt.get(path)!;
    for (const target of loads.targets) visit(target);
    for (const specifier of loads.dynamicImports)
      visit(resolveSpecifier(path, specifier, knownPaths));
  }
  return owners;
}

/** The module-local part of {@link serverImportOwnerPaths} for one module. */
interface ModuleLoadsV1 {
  /** The module holds a server placement root ({@link moduleContainsServerTier}). */
  readonly containsServerTier: boolean;
  /**
   * The project target of each `import "./m"` and each re-export (the server code keeps a
   * re-export, so its module loads with this one), in statement order.
   */
  readonly targets: readonly string[];
  /** Each literal `import()` specifier. */
  readonly dynamicImports: readonly string[];
}

/** {@link moduleLoadsOf} of each immutable module ({@link isImmutableNfNode}). */
const moduleLoads = new WeakMap<DeclNode, ModuleLoadsV1>();

function moduleLoadsOf(module: DeclNode): ModuleLoadsV1 {
  const cached = moduleLoads.get(module);
  if (cached !== undefined) return cached;
  const targets: string[] = [];
  for (const statement of moduleStatements(module)) {
    if (SideEffectImport.is(statement) && SideEffectImport.targetKind(statement) === "project") {
      targets.push(SideEffectImport.target(statement));
    }
    if (
      ImportDecl.is(statement) &&
      statement.exported === true &&
      ImportDecl.targetKind(statement) === "project"
    ) {
      targets.push(ImportDecl.target(statement));
    }
  }
  const dynamicImports: string[] = [];
  forEachDynamicImport(module, module, (specifier) => dynamicImports.push(specifier));
  const loads = { containsServerTier: moduleContainsServerTier(module), targets, dynamicImports };
  if (isImmutableNfNode(module)) moduleLoads.set(module, loads);
  return loads;
}

function paramBindingNamesOf(param: DeclNode): readonly string[] {
  if (Param.is(param)) return [Param.name(param)];
  if (PatternParam.is(param)) return bindingNames(PatternParam.pattern(param));
  return [];
}

function childSlot(parent: DeclNode, child: DeclNode, preferLast: boolean): number {
  let found = -1;
  for (let i = 0; i < childCount(parent); i += 1) {
    if (childAt(parent, i) !== child) continue;
    if (!preferLast) return i;
    found = i;
  }
  return found;
}

function isFunctionScope(node: DeclNode): boolean {
  return InlineServerFunction.is(node) || FunctionLike.is(node) || node.kind === "ComponentDecl";
}

function nestedFunctionBetween(path: readonly DeclNode[], from: number, to: number): boolean {
  for (let i = from + 1; i < to; i += 1) {
    const node = path[i];
    if (node !== undefined && isFunctionScope(node)) return true;
  }
  return false;
}

/** Property-name / binder Idents are not capability uses. */
function isBindingPositionIdent(node: DeclNode, ancestors: readonly DeclNode[]): boolean {
  const path = [...ancestors, node];
  for (let i = path.length - 2; i >= 0; i -= 1) {
    const parent = path[i]!;
    const child = path[i + 1]!;
    const slot = childSlot(parent, child, false);
    // Split forms (PatternProp/PatternDefault, Param/PatternParam) dispatch before the kind tests.
    if (PatternProp.is(parent)) {
      if (slot === PatternProp.slots.target) continue;
      return false;
    }
    if (PatternDefault.is(parent)) {
      if (slot === PatternDefault.slots.target) continue;
      return false;
    }
    if (PatternParam.is(parent)) return slot === PatternParam.slots.pattern;
    if (Param.is(parent)) return false;
    if (Try.is(parent)) return slot === Try.slots.catchBinding;
    if (
      parent.kind === "ArrayPattern" ||
      parent.kind === "ObjectPattern" ||
      parent.kind === "RestElement"
    ) {
      continue;
    }
    if (VarDecl.is(parent)) return slot === VarDecl.slots.target;
    if (ForOf.is(parent)) return slot === ForOf.slots.target;
    return false;
  }
  return false;
}

function paramListHasName(paramList: DeclNode, name: string): boolean {
  if (!ParamList.is(paramList)) return false;
  return ParamList.params(paramList).some((param) => paramBindingNamesOf(param).includes(name));
}

function priorParamsHaveName(paramList: DeclNode, paramIndex: number, name: string): boolean {
  if (!ParamList.is(paramList)) return false;
  // Parameters start at child 0, so `paramIndex` (a child index) is the list index.
  for (let i = 0; i < Math.min(paramIndex, ParamList.paramCount(paramList)); i += 1) {
    if (paramBindingNamesOf(ParamList.param(paramList, i)).includes(name)) return true;
  }
  return false;
}

function inPatternDefault(path: readonly DeclNode[], from: number): boolean {
  for (let i = from; i < path.length - 1; i += 1) {
    const node = path[i]!;
    if (isFunctionScope(node)) return false;
    const defaultSlot = PatternProp.is(node)
      ? PatternProp.slots.default
      : PatternDefault.is(node)
        ? PatternDefault.slots.default
        : undefined;
    if (defaultSlot === undefined) continue;
    const next = path[i + 1];
    if (next !== undefined && childSlot(node, next, true) === defaultSlot) return true;
  }
  return false;
}

function paramNamesInTdZ(
  param: DeclNode,
  name: string,
  path: readonly DeclNode[],
  paramIndex: number,
): boolean {
  if (!paramBindingNamesOf(param).includes(name)) return false;
  const next = path[paramIndex + 1];
  if (next === undefined) return false;
  const slot = childSlot(param, next, true);
  if (Param.is(param)) return slot === Param.slots.default;
  if (!PatternParam.is(param)) return false;
  if (slot === PatternParam.slots.default) return true;
  return slot === PatternParam.slots.pattern && inPatternDefault(path, paramIndex + 1);
}

function moduleBlockBinds(
  scope: DeclNode,
  name: string,
  path: readonly DeclNode[],
  scopeIndex: number,
): boolean {
  const extras = moduleImportLocalsOf(scope as NormNode);
  if (extras?.has(name) === true) return true;
  const stmt = path[scopeIndex + 1];
  if (stmt === undefined) return false;
  // Module and Block statements start at child 0, so the child slot is the statement index.
  const stmtIndex = childSlot(scope, stmt, false);
  const statements = statementsOf(scope);
  for (let i = 0; i < statements.length; i += 1) {
    const child = statements[i]!;
    if (Object.prototype.hasOwnProperty.call(HOIST_EXCLUSIONS, child.kind)) continue;
    if (child.kind === "VarDecl") {
      if (!declarationLocalNames(child).includes(name)) continue;
      // Own initializer stays in TDZ, including through a nested arrow/IIFE.
      // A prior VarDecl is visible to later statements, not to Idents inside
      // a function in this scope: interp declares the const after the
      // initializer, so a hoisted helper called from that initializer still
      // resolves to the endowed capability.
      if (i < stmtIndex && !nestedFunctionBetween(path, scopeIndex, path.length - 1)) {
        return true;
      }
      continue;
    }
    if (declarationLocalNames(child).includes(name)) return true;
  }
  return false;
}

function functionBinds(
  scope: DeclNode,
  name: string,
  path: readonly DeclNode[],
  scopeIndex: number,
): boolean {
  if (FunctionExpr.is(scope) && FunctionExpr.name(scope) === name) return true;
  const paramList = functionParts(scope)?.params;
  if (paramList === undefined) return false;
  const next = path[scopeIndex + 1];
  if (next !== paramList) return paramListHasName(paramList, name);
  const param = path[scopeIndex + 2];
  if (param === undefined || (!Param.is(param) && !PatternParam.is(param))) return false;
  const paramIndex = childSlot(paramList, param, false);
  if (priorParamsHaveName(paramList, paramIndex, name)) return true;
  if (paramNamesInTdZ(param, name, path, scopeIndex + 2)) return false;
  return paramBindingNamesOf(param).includes(name);
}

function switchBinds(
  scope: DeclNode,
  name: string,
  path: readonly DeclNode[],
  scopeIndex: number,
): boolean {
  const next = path[scopeIndex + 1];
  if (next === undefined || !SwitchStmt.is(scope) || next === SwitchStmt.discriminant(scope))
    return false;
  return switchStatements(scope).some((statement) =>
    declarationLocalNames(statement).includes(name),
  );
}

function componentBinds(scope: DeclNode, name: string, next: DeclNode | undefined): boolean {
  const params = ComponentDecl.is(scope) ? ComponentDecl.params(scope) : undefined;
  if (params === undefined || next === params) return false;
  if (ComponentPropsParam.is(params)) return ComponentPropsParam.local(params) === name;
  if (!ComponentParams.is(params)) return false;
  for (let i = 0; i < ComponentParams.bindingCount(params); i += 1) {
    if (ComponentParams.bindingLocal(params, i) === name) return true;
  }
  return false;
}

function forOfBinds(
  scope: DeclNode,
  name: string,
  path: readonly DeclNode[],
  scopeIndex: number,
): boolean {
  if (!ForOf.is(scope)) return false;
  if (!bindingNames(ForOf.target(scope)).includes(name)) return false;
  const next = path[scopeIndex + 1];
  if (next === undefined) return false;
  const slot = childSlot(scope, next, false);
  if (slot === ForOf.slots.iterable) return false;
  if (slot === ForOf.slots.target) {
    return (
      nestedFunctionBetween(path, scopeIndex, path.length - 1) &&
      !inPatternDefault(path, scopeIndex + 1)
    );
  }
  return true;
}

function forBinds(
  scope: DeclNode,
  name: string,
  path: readonly DeclNode[],
  scopeIndex: number,
): boolean {
  if (!For.is(scope)) return false;
  const declarations = For.initDeclarations(scope);
  const declarationIndex = declarations.findIndex((declaration) =>
    bindingNames(VarDecl.target(declaration)).includes(name),
  );
  if (declarationIndex < 0) return false;
  if (path[scopeIndex + 1] === undefined) return false;
  // Earlier initializers have completed; own/later bindings remain in TDZ
  // unless the reference is deferred inside a function. `depth` is the
  // declaration's index in `path` (the declarations sit in a wrapper).
  for (let i = 0; i <= declarationIndex; i += 1) {
    const depth = scopeIndex + For.initDeclarationPath(scope, i).length;
    if (path[depth] !== For.initDeclaration(scope, i)) continue;
    return (
      nestedFunctionBetween(path, depth, path.length - 1) && !inPatternDefault(path, depth + 1)
    );
  }
  return true;
}

function tryBinds(scope: DeclNode, name: string, next: DeclNode | undefined): boolean {
  if (!Try.is(scope)) return false;
  const catchBinder = Try.catchBinding(scope);
  if (catchBinder === undefined || !bindingNames(catchBinder).includes(name)) {
    return false;
  }
  if (next === undefined) return false;
  const slot = childSlot(scope, next, false);
  return slot === Try.slots.catchBinding || slot === Try.slots.catchBlock;
}

/**
 * True prior/outer lexical binders, not the binder of this initializer or
 * default (nested functions in that expression included). Later same-scope
 * VarDecls and later params stay in TDZ; a same-scope VarDecl does not shadow
 * Idents inside a function in that scope.
 */
function isLexicallyVisible(name: string, node: DeclNode, ancestors: readonly DeclNode[]): boolean {
  const path = [...ancestors, node];
  for (let i = path.length - 2; i >= 0; i -= 1) {
    const scope = path[i]!;
    if (scope.kind === "Module" || scope.kind === "Block") {
      if (moduleBlockBinds(scope, name, path, i)) return true;
      continue;
    }
    if (InlineServerFunction.is(scope) || FunctionLike.is(scope)) {
      if (functionBinds(scope, name, path, i)) return true;
      continue;
    }
    if (scope.kind === "SwitchStmt") {
      if (switchBinds(scope, name, path, i)) return true;
      continue;
    }
    if (scope.kind === "ComponentDecl") {
      if (componentBinds(scope, name, path[i + 1])) return true;
      continue;
    }
    if (scope.kind === "ForOf") {
      if (forOfBinds(scope, name, path, i)) return true;
      continue;
    }
    if (scope.kind === "For") {
      if (forBinds(scope, name, path, i)) return true;
      continue;
    }
    if (scope.kind === "Try") {
      if (tryBinds(scope, name, path[i + 1])) return true;
    }
  }
  return false;
}

/**
 * Free reserved-capability identifiers (`drizzle`, `Storage`, `currentUser`)
 * require their exact canonical import or a real lexical shadow. An unrelated
 * import aliased to one of those names does not grant capability authority.
 * Imported collection operations and schema tables have their own server-only
 * placement check ({@link placementUsesOf}).
 */
function validateUnimportedCapabilities(files: readonly ServerOperationAdmissionFile[]): void {
  for (const file of files) {
    const importLocals = new Set(
      (file.imports ?? []).flatMap((binding) => {
        const canonical = RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER.get(binding.specifier);
        return canonical !== undefined &&
          binding.local === canonical &&
          binding.imported === canonical
          ? [canonical]
          : [];
      }),
    );
    // A module-scope project import binds its local, but an alias to a capability name is not
    // the capability: only the canonical import or a nested lexical shadow is.
    const projectImportLocals = moduleImportLocalsOf(file.module as NormNode);
    walkLexicalScopes(
      file.module as NormNode,
      (node, bound, _top, _ancestors, boundBelowRoot) => {
        if (!Ident.is(node)) return;
        const name: string | undefined = Ident.name(node);
        if (name === undefined || boundBelowRoot(name) || importLocals.has(name)) return;
        if (bound(name) && projectImportLocals?.has(name) !== true) return;
        for (const [specifier, canonical] of RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER) {
          if (name !== canonical) continue;
          failServerOperation(
            `free ${canonical} identifier requires import { ${canonical} } from "${specifier}"`,
            { callSite: canonical },
          );
        }
      },
      { importLocals },
    );
  }
}

/**
 * A free `process` read in one module (KST_CLIENT_READS_PROCESS, KST_STRICT_MODULE_READS_ENV), or an
 * `import.meta.env` read (`importMetaEnvReferencesV1`; KST_STRICT_MODULE_READS_ENV).
 */
export interface ProcessReferenceV1 {
  /**
   * The authored spelling: `process`; `globalThis.process` with the global-object path as read
   * (`window.self.process`), type wrappers left out; or `import.meta.env`.
   */
  readonly form: string;
  /**
   * Inside a top-level function or class that runs only when used ({@link inHelperBody}): placed
   * by that helper's server ownership.
   */
  readonly helperBody: boolean;
  /** The top-level statement's declared name when it declares one. */
  readonly declaration?: string;
  /** Inside the body of a `"use server"` function: never client code. */
  readonly serverBody: boolean;
}

/**
 * Free identifiers that name the global object in compiled client code: the browser's aliases the
 * gate admits as ambient values (`window`, `self`, `frames`, `parent` and `top` are the window when
 * the page is not framed) and Node's `global`, which the SSR worker's realm defines.
 */
const GLOBAL_OBJECT_NAMES: ReadonlySet<string> = new Set([
  "globalThis",
  "window",
  "self",
  "frames",
  "parent",
  "top",
  "global",
]);

type ScopeBound = (name: string) => boolean;

/** The static key of an optional-chain segment: `?.name` or `?.["name"]`. */
function chainSegmentName(segment: DeclNode | undefined): string | undefined {
  return segment === undefined
    ? undefined
    : ChainMember.is(segment)
      ? ChainMember.name(segment)
      : ChainIndex.is(segment)
        ? staticStringValue(ChainIndex.index(segment))
        : undefined;
}

/**
 * The authored path of `node` when it is the global object, read through type assertions and
 * non-null wrappers (parentheses do not survive normalization): an unbound global-object
 * identifier, or a static member of the global object whose key names it again
 * (`globalThis.window`, `window.self`).
 */
function globalObjectPath(node: DeclNode, bound: ScopeBound): string | undefined {
  const value = unwrapAsExpr(node);
  if (Ident.is(value)) {
    const name = Ident.name(value);
    return GLOBAL_OBJECT_NAMES.has(name) && !bound(name) ? name : undefined;
  }
  const read = globalMemberRead(value, bound);
  return read !== undefined && GLOBAL_OBJECT_NAMES.has(read.member)
    ? `${read.object}.${read.member}`
    : undefined;
}

/**
 * A static member read of the global object: `object.member`, `object["member"]`, or a segment of
 * an optional chain over it (`object?.member`). A chain's leading global-object keys stay the
 * global object, so `globalThis?.window?.process` reads `process`.
 */
function globalMemberRead(
  node: DeclNode,
  bound: ScopeBound,
): { readonly object: string; readonly member: string } | undefined {
  if (Member.is(node) || Index.is(node)) {
    const member = staticMemberName(node);
    const object =
      member === undefined
        ? undefined
        : globalObjectPath(Member.is(node) ? Member.object(node) : Index.object(node), bound);
    return object === undefined ? undefined : { object, member: member! };
  }
  if (!OptionalChain.is(node)) return undefined;
  let object = globalObjectPath(OptionalChain.base(node), bound);
  if (object === undefined) return undefined;
  const segments = OptionalChain.segments(node);
  for (let at = 0; at < segments.length; at += 1) {
    const member = chainSegmentName(segments[at]);
    if (member === undefined) return undefined;
    if (!GLOBAL_OBJECT_NAMES.has(member) || at === segments.length - 1) return { object, member };
    object = `${object}.${member}`;
  }
  return undefined;
}

/**
 * The path of a `process` key that the object pattern `pattern` binds from the global object at
 * `object`: `{ process }`, `{ process: p }`, `{ process: { env } = {} }`, or a nested pattern under
 * a global-object key (`{ window: { process } }`).
 */
function globalProcessKeyPath(pattern: DeclNode, object: string): string | undefined {
  if (!ObjectPattern.is(pattern)) return undefined;
  for (const property of ObjectPattern.properties(pattern)) {
    if (!PatternProp.is(property)) continue;
    const key = PatternProp.key(property);
    if (key === "process") return `${object}.process`;
    if (!GLOBAL_OBJECT_NAMES.has(key)) continue;
    const nested = globalProcessKeyPath(PatternProp.target(property), `${object}.${key}`);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

/** A binding pattern and the value it destructures: a declaration, a parameter default or a pattern default. */
function destructuredValue(
  node: DeclNode,
): { readonly pattern: DeclNode; readonly value: DeclNode } | undefined {
  const pair = (pattern: DeclNode, value: DeclNode | undefined) =>
    value === undefined ? undefined : { pattern, value };
  if (VarDecl.is(node)) return pair(VarDecl.target(node), VarDecl.init(node));
  if (PatternParam.is(node)) return pair(PatternParam.pattern(node), PatternParam.default(node));
  if (PatternProp.is(node)) return pair(PatternProp.target(node), PatternProp.default(node));
  if (PatternDefault.is(node))
    return pair(PatternDefault.target(node), PatternDefault.default(node));
  return undefined;
}
const PROCESS_REFERENCES = new WeakMap<DeclNode, readonly ProcessReferenceV1[]>();

/**
 * Every free `process` reference of `module`, in walk order: an unbound identifier `process` (not
 * a local, parameter or import of that name), a member `process` of the global object
 * (`globalObjectPath`), or a `process` key destructured from it. Aliasing the global object
 * through a variable, `Reflect.get`, or an argument is not seen. Modules are immutable, so the
 * answer is kept per module node.
 */
export function processReferencesV1(module: DeclNode): readonly ProcessReferenceV1[] {
  const cached = PROCESS_REFERENCES.get(module);
  if (cached !== undefined) return cached;
  const rows: ProcessReferenceV1[] = [];
  walkLexicalScopes(module as NormNode, (node, bound, topLevel, ancestors) => {
    let form: string | undefined;
    if (Ident.is(node)) {
      if (
        Ident.name(node) === "process" &&
        !bound("process") &&
        !isBindingPositionIdent(node, ancestors)
      )
        form = "process";
    } else {
      const read = globalMemberRead(node, bound);
      if (read !== undefined && read.member === "process") form = `${read.object}.process`;
      const destructured = read === undefined ? destructuredValue(node) : undefined;
      if (destructured !== undefined) {
        const object = globalObjectPath(destructured.value, bound);
        if (object !== undefined) form = globalProcessKeyPath(destructured.pattern, object);
      }
    }
    if (form === undefined) return;
    const declaration = declarationLocalNames(topLevel)[0];
    rows.push(
      Object.freeze({
        form,
        helperBody: inHelperBody(node, topLevel, ancestors),
        ...(declaration === undefined ? {} : { declaration }),
        serverBody: inOwnedServerBody(node, topLevel, ancestors),
      }),
    );
  });
  const frozen = Object.freeze(rows);
  PROCESS_REFERENCES.set(module, frozen);
  return frozen;
}

const IMPORT_META_ENV_REFERENCES = new WeakMap<DeclNode, readonly ProcessReferenceV1[]>();

/** Every `import.meta.env` read of `module` (an `ImportMetaEnv` node), in walk order; kept per module node. */
export function importMetaEnvReferencesV1(module: DeclNode): readonly ProcessReferenceV1[] {
  const cached = IMPORT_META_ENV_REFERENCES.get(module);
  if (cached !== undefined) return cached;
  const rows: ProcessReferenceV1[] = [];
  walkLexicalScopes(module as NormNode, (node, _bound, topLevel, ancestors) => {
    if (node.kind !== "ImportMetaEnv") return;
    const declaration = declarationLocalNames(topLevel)[0];
    rows.push(
      Object.freeze({
        form: "import.meta.env",
        helperBody: inHelperBody(node, topLevel, ancestors),
        ...(declaration === undefined ? {} : { declaration }),
        serverBody: inOwnedServerBody(node, topLevel, ancestors),
      }),
    );
  });
  const frozen = Object.freeze(rows);
  IMPORT_META_ENV_REFERENCES.set(module, frozen);
  return frozen;
}

/**
 * The environment names `module` reads with a literal key, in walk
 * order with repeats: `process.env.NAME` and `process.env["NAME"]` over a free `process`, and the same
 * on `import.meta.env`, through type wrappers; the first segment of an optional chain over either
 * (`process?.env?.NAME` included); and the keys an object pattern destructures from either (a
 * declaration, parameter default or pattern default). A computed key names nothing. With
 * `statements`, only reads inside those top-level statements count (a unit's partition body).
 */
function environmentReadNamesV1(
  module: DeclNode,
  statements?: ReadonlySet<NormNode>,
): readonly string[] {
  const names: string[] = [];
  walkLexicalScopes(module as NormNode, (node, bound, topLevel) => {
    if (statements !== undefined && !statements.has(topLevel)) return;
    const freeProcess = (value: DeclNode): boolean => {
      const read = unwrapAsExpr(value);
      return Ident.is(read) && Ident.name(read) === "process" && !bound("process");
    };
    const isEnv = (value: DeclNode): boolean => {
      const read = unwrapAsExpr(value);
      return (
        read.kind === "ImportMetaEnv" ||
        ((Member.is(read) || Index.is(read)) &&
          staticMemberName(read) === "env" &&
          freeProcess(Member.is(read) ? Member.object(read) : Index.object(read)))
      );
    };
    let name: string | undefined;
    if (Member.is(node) || Index.is(node)) {
      if (isEnv(Member.is(node) ? Member.object(node) : Index.object(node)))
        name = staticMemberName(node);
    } else if (OptionalChain.is(node)) {
      const base = OptionalChain.base(node);
      const segments = OptionalChain.segments(node);
      if (isEnv(base)) name = chainSegmentName(segments[0]);
      else if (freeProcess(base) && chainSegmentName(segments[0]) === "env")
        name = chainSegmentName(segments[1]);
    } else {
      const destructured = destructuredValue(node);
      if (
        destructured !== undefined &&
        isEnv(destructured.value) &&
        ObjectPattern.is(destructured.pattern)
      ) {
        for (const property of ObjectPattern.properties(destructured.pattern)) {
          if (PatternProp.is(property)) names.push(PatternProp.key(property));
        }
      }
    }
    if (name !== undefined) names.push(name);
  });
  return Object.freeze(names);
}

/**
 * One prepared NF unit: its id (`PreparedNfUnit.id`, the content id of its bytes, which cover its
 * projection, module NF and body), its module NF and the top-level statements its partition keeps.
 */
type EnvironmentReadUnitV1 = {
  readonly id: string;
  readonly node: NormNode;
  readonly unit: { readonly projection: string; readonly body: readonly number[] };
};

/**
 * Each projection's names of the units its latest call read, by unit id. A warm record keeps an
 * unchanged unit, so a publication walks only the units its edit prepared again. The id covers
 * everything the walk reads, so a unit prepared again with equal content is not walked again; a
 * restart seeds the map from the snapshot ({@link seedUnitEnvironmentReadNamesV1}).
 */
const UNIT_ENVIRONMENT_READ_NAMES = new Map<string, ReadonlyMap<string, readonly string[]>>();

/**
 * The sorted unique names {@link environmentReadNamesV1} finds in NF units: each unit's module NF
 * (`node`) limited to the top-level statements its partition keeps (`unit.body`). Publication
 * lists them as the environment names interpreted code reads.
 */
export function unitEnvironmentReadNamesV1(
  units: Iterable<EnvironmentReadUnitV1>,
): readonly string[] {
  const names = new Set<string>();
  const latest = new Map<string, Map<string, readonly string[]>>();
  let walked = 0;
  for (const prepared of units) {
    const projection = prepared.unit.projection;
    let unitNames = UNIT_ENVIRONMENT_READ_NAMES.get(projection)?.get(prepared.id);
    if (unitNames === undefined) {
      const statements = moduleStatements(prepared.node);
      const kept = new Set(prepared.unit.body.map((index) => statements[index]!));
      unitNames = environmentReadNamesV1(prepared.node as DeclNode, kept);
      walked += 1;
    }
    let read = latest.get(projection);
    if (read === undefined) latest.set(projection, (read = new Map()));
    read.set(prepared.id, unitNames);
    for (const name of unitNames) names.add(name);
  }
  for (const [projection, read] of latest) UNIT_ENVIRONMENT_READ_NAMES.set(projection, read);
  workCount("nf.environment-read-names.units-walked", walked);
  return Object.freeze([...names].sort());
}

/** A unit's projection and id, and the names {@link unitEnvironmentReadNamesV1} found in it. */
export type UnitEnvironmentReadNamesRowV1 = readonly [
  projection: string,
  unitId: string,
  names: readonly string[],
];

/**
 * The names of the units each projection's latest {@link unitEnvironmentReadNamesV1} call read, in
 * projection and id order: what a restart stores.
 */
export function unitEnvironmentReadNamesRowsV1(): readonly UnitEnvironmentReadNamesRowV1[] {
  return [...UNIT_ENVIRONMENT_READ_NAMES]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .flatMap(([projection, read]) =>
      [...read]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([id, names]) => [projection, id, names] as const),
    );
}

/**
 * Replace the known unit names with the rows a restart restored (of
 * {@link unitEnvironmentReadNamesRowsV1}). The client and server units are prepared again at
 * restart with the same content ids, so their first publication reads the stored names instead of
 * walking every unit.
 */
export function seedUnitEnvironmentReadNamesV1(rows: unknown): void {
  if (!Array.isArray(rows)) throw new TypeError("stored unit environment names must be a list");
  const restored = new Map<string, Map<string, readonly string[]>>();
  for (const row of rows as unknown[]) {
    if (
      !Array.isArray(row) ||
      typeof row[0] !== "string" ||
      typeof row[1] !== "string" ||
      !Array.isArray(row[2]) ||
      !(row[2] as unknown[]).every((name) => typeof name === "string")
    )
      throw new TypeError("stored unit environment names row is malformed");
    let read = restored.get(row[0]);
    if (read === undefined) restored.set(row[0], (read = new Map()));
    read.set(row[1], Object.freeze(row[2] as string[]));
  }
  UNIT_ENVIRONMENT_READ_NAMES.clear();
  for (const [projection, read] of restored) UNIT_ENVIRONMENT_READ_NAMES.set(projection, read);
}

/**
 * The modules KST_SERVER_FUNCTION_INVALID placement is judged over, and their declaration index (read only when some
 * module imports a placed capability). Placement is a fact of the complete project: whether a
 * helper is server-owned depends on every module that reaches it, and whether a module's top level
 * runs on the server depends on its importers (#1195).
 */
export interface ServerOperationPlacementProjectV1 {
  readonly files: readonly ServerOperationAdmissionFile[];
  readonly index: () => DeclIndex;
}

/**
 * Whether `file` imports a value whose KST_SERVER_FUNCTION_INVALID placement depends on the modules that reach it:
 * a `karst/db` collection operation or `drizzle`, a `karst/db/schema` table, `Storage` or
 * `currentUser`. Only such a module can be refused; a module without one never is.
 */
export function importsServerOperationPlacementV1(file: ServerOperationAdmissionFile): boolean {
  return dbPlacementRoots(file).length > 0 || storageAndAuthPlacementRoots(file).length > 0;
}

/**
 * KST_SERVER_FUNCTION_INVALID placement over the complete project `placement`: `karst/db` and `karst/db/schema`
 * values only in server function bodies and the helpers only they and HTTP handlers reach, and
 * `Storage` and `currentUser` only in server bodies of the modules server code loads. What a
 * module reads and where it uses a placed import are its own, derived once per immutable module;
 * which helpers only server code reaches and which modules the server loads are the project's,
 * derived per call and joined to them.
 */
function enforceServerOperationPlacement(
  { files, index: indexOf }: ServerOperationPlacementProjectV1,
  routing: RoutingConfigurationV1 | undefined,
): void {
  if (!files.some(importsServerOperationPlacementV1)) return;
  const index = indexOf();
  const { helpers, clientReach, handlerReach, handlerFiles } = serverHelperOwnership(
    files,
    index,
    httpEntryRootsOf(files, index, routing),
  );
  const owners = serverImportOwnerPaths(files, handlerFiles);
  const owned = (
    path: string,
    name: string | undefined,
    set: ReadonlySet<string> | HttpEntryRootsV1,
  ) => {
    const declaration = name === undefined ? undefined : declarationAt(index, path, name);
    return declaration !== undefined && set.has(declaration.identity);
  };
  // A Storage/currentUser refusal reports before any `karst/db` one in the project, so the
  // `karst/db` refusal waits until every module's Storage/currentUser check has passed.
  let dbRefusal: { readonly path: string; readonly use: PlacementUsesV1["db"][number] } | undefined;
  for (const file of files) {
    // A module the server loads is checked throughout; a module only client code loads is not.
    const storage = owners.has(file.path);
    const uses = placementUsesOf(file, storage);
    if (uses === undefined) continue;
    if (storage) {
      for (const use of uses.storage) {
        const refusal =
          use.handler !== undefined &&
          handlerReach.size > 0 &&
          owned(file.path, use.handler, handlerReach)
            ? use.inHandler
            : use.elsewhere;
        if (refusal !== undefined)
          failServerOperation(refusal.reason, { callSite: refusal.callSite });
      }
    }
    // The first refused module by path, so a bounded derivation, which orders the modules it
    // normalizes first, names the same one.
    if (dbRefusal === undefined || file.path < dbRefusal.path) {
      const use = uses.db.find((row) => !owned(file.path, row.helper, helpers));
      if (use !== undefined) dbRefusal = { path: file.path, use };
    }
  }
  if (dbRefusal === undefined) return;
  const { use } = dbRefusal;
  const named = use.helper ?? use.declaration;
  const declaration = named === undefined ? undefined : declarationAt(index, dbRefusal.path, named);
  const node = declaration?.declaration;
  // No client code reaches it: a helper whose server callers are still to be written, or a
  // `const`-bound function, which only a function declaration can replace as a helper.
  const form =
    node === undefined || clientReach.has(declaration!.identity)
      ? "client"
      : use.helper !== undefined && FuncDecl.is(node) && node.defaultExport !== true
        ? "uncalled"
        : boundFunction(node)
          ? boundForm(node)
          : "client";
  throw dbPlacementRefusal(dbRefusal.path, use, form);
}

/**
 * KST_SERVER_FUNCTION_INVALID of a `karst/db` use outside a server function: what it is, the module
 * and declaration that hold it, and the server function to move it into (`form` `client`); for a
 * helper no code calls yet (`uncalled`, such as a guard written before its actions), the server
 * functions to write beside it; for a `const`-bound function no client code reaches (`boundForm`),
 * the function declaration to write instead. `modulePath` and
 * `useStart` (the use's source offset, on a parsed module's proto) let the normalization add the
 * use's candidate position (`locatedAdmission`). Refusal path only.
 */
function dbPlacementRefusal(
  path: string,
  use: PlacementUsesV1["db"][number],
  form: "client" | "uncalled" | BoundFormV1,
): NormalizeError {
  const { reason, callSite } = use.refusal;
  const what =
    use.specifier === "karst/db/schema"
      ? `\`${callSite}\`, a generated database table from karst/db/schema,`
      : use.imported === "*"
        ? `\`${callSite}\`, the karst/db module,`
        : use.imported === "collection" || use.imported === "drizzle"
          ? `\`${callSite}\`, from karst/db,`
          : `\`${callSite}\`, a karst/db collection operation,`;
  const where =
    use.declaration === undefined
      ? `at the top level of ${path}`
      : `in \`${use.declaration}\` in ${path}`;
  // A database write runs in a server function a Router action calls; anything else reads in a
  // GET a Router query reads.
  const writes =
    use.specifier === "karst/db" &&
    COLLECTION_OPERATION_METHODS.has(use.imported) &&
    !COLLECTION_READ_METHODS.has(use.imported);
  // A top-level function other than a component becomes the server function; else a new one.
  const rewrite =
    use.declaration !== undefined &&
    !/^[A-Z]/u.test(use.declaration) &&
    use.ancestors.some((node) => FunctionLike.is(node));
  const name = rewrite ? use.declaration! : writes ? "saveRows" : "loadRows";
  const body =
    use.specifier === "karst/db/schema" ||
    use.imported === "collection" ||
    use.imported === "drizzle"
      ? `/* the code that uses ${callSite} */`
      : writes
        ? `await ${callSite}(...);`
        : `return ${use.imported === "*" ? `${callSite}.find` : callSite}(...);`;
  const lead = rewrite
    ? `Write \`${name}\` as a server function: `
    : "Move the use into a server function: ";
  const called = rewrite ? ` where it called \`${name}(id)\`` : "";
  const run = `run${name[0]!.toUpperCase()}${name.slice(1)}`;
  const fix =
    typeof form === "object"
      ? `Declare \`${use.declaration}\` with \`function\` instead of \`const\`, as ` +
        `\`${form.async ? "async " : ""}function ${use.declaration}(...) { ... }\` with the same ` +
        `parameters and body${form.exported ? " (keep its `export`)" : ""}, and call it only from ` +
        `server functions: a function declaration only server functions call may use ` +
        `\`${callSite}\`; a \`const\` bound to a function never may. `
      : form === "uncalled"
        ? `No server function calls \`${use.declaration}\` yet. Keep it, and in the same write add the server ` +
          `functions that call it, such as an action's \`async (data) => { "use server"; ` +
          `await ${use.declaration}(data); ... }\`: a function only server functions call may use ` +
          `\`${callSite}\`. `
        : writes
          ? `${lead}\`export async function ${name}(id: string) { "use server"; ${body} }\`. ` +
            `Call it through a Router action declared at module level, \`const ${name}Action = action(${name});\`; ` +
            `in the component, bind \`const ${run} = useAction(${name}Action);\` ` +
            '(`import { action, useAction } from "@solidjs/router"`) ' +
            `and call \`${run}(id)\`${called}. `
          : `${lead}\`const ${name} = GET(async (id: string) => { "use server"; ${body} });\` ` +
            '(`import { GET } from "@solidjs/web/server-functions"`; export it when another module imports it). ' +
            `Read it through a Router query declared at module level, \`const ${name}Query = query(${name}, "${name}");\`, ` +
            `and in the component call \`${name}Query(id)\`${called}, ` +
            `as \`const row = createMemo(() => ${name}Query(params.id));\`. `;
  const error = new NormalizeError(
    "KST_SERVER_FUNCTION_INVALID",
    `${what} runs only inside a server function or inside a top-level function that only server ` +
      `functions call; its use ${where} is in neither. ` +
      fix +
      'Check: the result\'s status is "saved".',
    { id: "fix-server-operation", params: { reason, callSite, modulePath: path } },
  );
  const start = [use.node, ...[...use.ancestors].reverse()]
    .map((node) => (node as { readonly span?: { readonly start: number } }).span?.start)
    .find((offset) => offset !== undefined);
  if (start !== undefined) Object.assign(error, { useStart: start });
  return error;
}

/** A KST_SERVER_FUNCTION_INVALID refusal of one use: its reason and the imported local it names. */
interface PlacementRefusalV1 {
  readonly reason: string;
  readonly callSite: string;
}

/**
 * The module-local part of one module's KST_SERVER_FUNCTION_INVALID placement check, in walk order: each use of a
 * placed import outside a server body, with what decides it from the project's ownership.
 */
interface PlacementUsesV1 {
  /**
   * `Storage`/`currentUser`/`asSystem` uses ({@link storageAndAuthPlacementRoots}): they execute
   * only inside an admitted server body of a module the server loads
   * ({@link serverImportOwnerPaths}). `handler` is the top-level function whose body holds the
   * use; when an HTTP handler reaches it, `inHandler` decides the use, else `elsewhere`. An HTTP
   * handler is anonymous: `currentUser()` answers null there. It has no storage capability, so
   * `Storage` refuses in its body and in every helper it reaches, as elsewhere outside a server
   * function.
   */
  readonly storage: readonly {
    readonly handler: string | undefined;
    readonly inHandler: PlacementRefusalV1 | undefined;
    readonly elsewhere: PlacementRefusalV1 | undefined;
  }[];
  /**
   * `karst/db` and `karst/db/schema` uses ({@link dbPlacementRoots}): collection operations and
   * generated native tables are server-only values, and the one module-evaluation exception is an
   * inert collection declaration. One in the body of the top-level `helper` is admitted when only
   * server code reaches that helper. Exact operation and table reach is derived by the downstream
   * effects gate; this placement check does not mint a second database authority.
   */
  readonly db: readonly {
    readonly helper: string | undefined;
    readonly refusal: PlacementRefusalV1;
    /** The use's import (`find` from `karst/db`) and the top-level declaration holding it, for the message. */
    readonly imported: string;
    readonly specifier: string;
    readonly declaration: string | undefined;
    /** The use and its ancestors, which locate a refusal (`dbPlacementRefusal`). */
    readonly node: DeclNode;
    readonly ancestors: readonly DeclNode[];
  }[];
}

/** {@link placementUsesOf} per immutable module ({@link isImmutableNfNode}) and placed-import set. */
const placementUses = new WeakMap<DeclNode, Map<string, PlacementUsesV1>>();

function placementRootsKey(
  dbRoots: readonly CollectionPlacementRoot[],
  storageRoots: readonly { readonly local: string; readonly canonical: string }[],
): string {
  return JSON.stringify([
    dbRoots.map((root) => [root.local, root.imported, root.specifier]),
    storageRoots.map((root) => [root.local, root.canonical]),
  ]);
}

/**
 * The placement uses of `file`'s module, or undefined when it has none to check. One lexical walk
 * serves both checks; an immutable module is walked once per placed-import set. A module that is
 * not immutable leaves out its storage uses unless `storage` asks for them.
 */
function placementUsesOf(
  file: ServerOperationAdmissionFile,
  storage: boolean,
): PlacementUsesV1 | undefined {
  const dbRoots = dbPlacementRoots(file);
  const allStorageRoots = storageAndAuthPlacementRoots(file);
  if (dbRoots.length === 0 && allStorageRoots.length === 0) return undefined;
  const immutable = isImmutableNfNode(file.module);
  const storageRoots = immutable || storage ? allStorageRoots : [];
  if (dbRoots.length === 0 && storageRoots.length === 0) return undefined;
  const key = immutable ? placementRootsKey(dbRoots, storageRoots) : "";
  let byRoots = immutable ? placementUses.get(file.module) : undefined;
  const cached = byRoots?.get(key);
  if (cached !== undefined) return cached;
  workCount("nf.server-placement.modules-walked");
  const storageOnly = storageRoots.filter((root) => root.canonical === "Storage");
  const uses: {
    storage: PlacementUsesV1["storage"][number][];
    db: PlacementUsesV1["db"][number][];
  } = { storage: [], db: [] };
  walkLexicalScopes(file.module as NormNode, (node, bound, topLevel, ancestors) => {
    if (inOwnedServerBody(node, topLevel, ancestors)) return false;
    if (storageRoots.length > 0) {
      const handler = httpEntryCandidate(node, topLevel, ancestors);
      const inHandler =
        handler !== undefined && Ident.is(node) && !isBindingPositionIdent(node, ancestors)
          ? unownedPlacementRefusal(
              node,
              ancestors,
              storageOnly,
              "HTTP handlers have no Storage capability",
            )
          : undefined;
      const elsewhere = storagePlacementRefusal(node, ancestors, storageRoots);
      if (inHandler !== undefined || elsewhere !== undefined)
        uses.storage.push({ handler, inHandler, elsewhere });
    }
    if (dbRoots.length > 0 && Ident.is(node)) {
      const name = Ident.name(node);
      const imported = dbRoots.find(
        (root) =>
          name === root.local &&
          !bound(root.local) &&
          !isCollectionDeclarationUse(node, ancestors, root),
      );
      if (imported !== undefined)
        uses.db.push({
          helper: inHelperBody(node, topLevel, ancestors)
            ? declarationLocalNames(topLevel)[0]
            : undefined,
          imported: imported.imported,
          specifier: imported.specifier,
          declaration: declarationLocalNames(topLevel)[0],
          node,
          ancestors,
          refusal: {
            reason:
              imported.specifier === "karst/db/schema"
                ? "generated database tables require a compiled server function"
                : "imported collection operation requires a compiled server function",
            callSite: imported.local,
          },
        });
    }
    return false;
  });
  if (immutable) {
    if (byRoots === undefined) placementUses.set(file.module, (byRoots = new Map()));
    byRoots.set(key, uses);
  }
  return uses;
}

/**
 * The module-local tables of one immutable module that the walks above derive from its NF alone:
 * the statement reach ({@link statementReachesOf}), the placement uses under the module's
 * placed-import key ({@link placementUsesOf}; absent without placed imports) and the `process` and
 * `import.meta.env` reads (KST_CLIENT_READS_PROCESS, KST_STRICT_MODULE_READS_ENV). A restart stores them beside the module's NF id and
 * seeds them into the restored module ({@link seedModuleAnalysisTablesV1}), so the first save
 * walks only the modules it changed; the project-wide join runs per call as before.
 */
export interface ModuleAnalysisTablesV1 {
  readonly reaches: readonly StatementReachV1[];
  readonly placement?: readonly [key: string, uses: PlacementUsesV1];
  readonly process: readonly ProcessReferenceV1[];
  readonly importMetaEnv: readonly ProcessReferenceV1[];
}

/** The tables of `file`'s module, walking what is not yet known; undefined when it is not immutable. */
export function moduleAnalysisTablesV1(
  file: ServerOperationAdmissionFile,
): ModuleAnalysisTablesV1 | undefined {
  if (!isImmutableNfNode(file.module)) return undefined;
  const uses = placementUsesOf(file, true);
  return {
    reaches: statementReachesOf(file.module),
    ...(uses === undefined
      ? {}
      : {
          placement: [
            placementRootsKey(dbPlacementRoots(file), storageAndAuthPlacementRoots(file)),
            uses,
          ] as const,
        }),
    process: processReferencesV1(file.module),
    importMetaEnv: importMetaEnvReferencesV1(file.module),
  };
}

function deeplyFrozen<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const field of Object.values(value)) deeplyFrozen(field);
    Object.freeze(value);
  }
  return value;
}

/**
 * Seed `module`'s walks with stored tables (parsed JSON of {@link moduleAnalysisTablesV1}, which no
 * one else holds) of the same NF content: the caller has checked the stored NF id against
 * `module`'s. A table whose shape does not fit the module throws; the caller derives cold. Placement
 * uses are kept under their stored key, so a module whose placed imports now differ walks again.
 */
export function seedModuleAnalysisTablesV1(module: DeclNode, stored: unknown): void {
  const tables = stored as ModuleAnalysisTablesV1;
  if (
    !isImmutableNfNode(module) ||
    typeof tables !== "object" ||
    tables === null ||
    !Array.isArray(tables.reaches) ||
    tables.reaches.length !== moduleStatements(module).length ||
    !Array.isArray(tables.process) ||
    !Array.isArray(tables.importMetaEnv) ||
    (tables.placement !== undefined &&
      (!Array.isArray(tables.placement) || typeof tables.placement[0] !== "string"))
  )
    throw new TypeError("stored module analysis tables do not fit the module");
  deeplyFrozen(tables);
  statementReaches.set(module, tables.reaches);
  PROCESS_REFERENCES.set(module, tables.process);
  IMPORT_META_ENV_REFERENCES.set(module, tables.importMetaEnv);
  if (tables.placement !== undefined)
    placementUses.set(module, new Map([[tables.placement[0], tables.placement[1]]]));
}

/**
 * The name of top-level function `topLevel` when `node` is in its body: the use is in an HTTP
 * handler's body when an HTTP handler reaches that function.
 */
function httpEntryCandidate(
  node: DeclNode,
  topLevel: DeclNode,
  ancestors: readonly DeclNode[],
): string | undefined {
  if (!FuncDecl.is(topLevel)) return undefined;
  const name = declarationLocalNames(topLevel)[0];
  const body = name === undefined ? undefined : functionParts(topLevel)?.body;
  return body !== undefined && (node === body || ancestors.includes(body)) ? name : undefined;
}

/**
 * The refusal of a `Storage`/`currentUser`/`asSystem` use outside a server body and outside an
 * HTTP handler's body. A VarDecl / Param / pattern binder does not shadow its own initializer or
 * default, including through a nested arrow/IIFE in that expression: those sites run at module
 * eval or helper entry with the name still in TDZ, so lookup reaches the endowed capability. A
 * same-scope VarDecl also does not shadow Idents inside a function in that scope (a hoisted
 * helper invoked from the initializer). True prior/outer lexical shadows still skip. Canonical
 * imports are not module children.
 */
function storagePlacementRefusal(
  node: DeclNode,
  ancestors: readonly DeclNode[],
  imports: readonly { readonly local: string; readonly canonical: ServerBodyCapabilityCanonical }[],
): PlacementRefusalV1 | undefined {
  if (VarDecl.is(node)) {
    const initializer = VarDecl.init(node);
    return initializer === undefined
      ? undefined
      : unownedPlacementRefusal(initializer, [...ancestors, node], imports);
  }
  // Split forms (Param/PatternParam, PatternProp/PatternDefault) dispatch before the kind tests.
  const defaultExpr = Param.is(node)
    ? Param.default(node)
    : PatternParam.is(node)
      ? PatternParam.default(node)
      : PatternProp.is(node)
        ? PatternProp.default(node)
        : PatternDefault.is(node)
          ? PatternDefault.default(node)
          : null;
  if (defaultExpr !== null) {
    return defaultExpr === undefined
      ? undefined
      : unownedPlacementRefusal(defaultExpr, [...ancestors, node], imports);
  }
  if (node.kind !== "Ident" || isBindingPositionIdent(node, ancestors)) return undefined;
  return unownedPlacementRefusal(node, ancestors, imports);
}

/** The refusal of `ident` when it names one of `imports` and no lexical binding shadows it. */
function unownedPlacementRefusal(
  ident: DeclNode,
  ancestors: readonly DeclNode[],
  imports: readonly { readonly local: string; readonly canonical: ServerBodyCapabilityCanonical }[],
  reason?: string,
): PlacementRefusalV1 | undefined {
  if (!Ident.is(ident)) return undefined;
  const name: string | undefined = Ident.name(ident);
  const imported = imports.find((root) => root.local === name);
  if (imported === undefined || isLexicallyVisible(name, ident, ancestors)) return undefined;
  return {
    reason:
      reason ?? `imported ${imported.canonical} is not an admitted server-operation placement`,
    callSite: imported.local,
  };
}

/**
 * One semantic admission pass for both honest source normalization and project
 * wire re-lowering. It traverses occurrences by position, never node identity.
 * `files` are the modules being admitted; placement is judged over `placement`, the complete
 * project, which a bounded normalization supplies (it holds only some of the project's modules).
 */
export function enforceServerOperationAdmission(
  files: readonly ServerOperationAdmissionFile[],
  index: DeclIndex,
  additionalQueryRoots: ServerOperationQueryRootsV1 = EMPTY_SERVER_OPERATION_QUERY_ROOTS,
  routing?: RoutingConfigurationV1,
  placement: ServerOperationPlacementProjectV1 | null = { files, index: () => index },
): void {
  validateUnimportedCapabilities(files);
  // Null: placement is not judged (a re-read of admitted source).
  if (placement !== null) enforceServerOperationPlacement(placement, routing);
  validateServerFunctions(files, additionalQueryRoots);
}
