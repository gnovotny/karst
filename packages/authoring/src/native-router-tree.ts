/**
 * Native Router tree and query-read projection.
 *
 * Native source-fact analysis owns route syntax and the query census owns the query-use carriers. This module
 * joins those already-authenticated rows into the route/read/active-view
 * projection consumed by the later artifact assembly task. It does not
 * inspect call edges, rediscover query uses, or implement Router behaviour.
 */
import { retainedFileRoutePagesV1 } from "./file-route-inventory.js";
import { sameValueV1 } from "./same-value";
import { canonicalBytewiseCompare } from "@karst/crypto";
import { reuseAssertEnabled, workCount } from "@karst/crypto/work";
import { transportTupleArityRefuses } from "@karst/server-operation";
import { firstServerAnalysisDifferenceV1 } from "./server-analysis-cutoff";
import {
  NATIVE_GENERATED_ROOT_PATH_V1,
  nativeFactsViewV1,
  nativeFileRouteDiagnosticsV1,
  nativeGeneratedRootOwnerV1,
  nativeRouteDeclarationSlotV1,
  nativeRouteProjectionV1,
  nativeRouteRoutingOfProjectV1,
  nativeTargetAtV1,
  nativeRouteFilePagesV1,
  refuseFileRoutesV1,
  peelOccurrenceV1,
  type NativeDeclaredRouteRowV1,
  type NativeFileRouteRowV1,
  type NativeRouteProjectionV1,
  type NativeRouteRoutingInputV1,
  type NativeFactsViewV1,
  type NativeOwnerV1,
  type NativeResolvedRouteV1,
  type NativeBindingIdentityV1,
  type NativeRouteAnchorV1,
  type NativeTargetV1,
  type NormProject,
} from "@karst/nf-transform";
import {
  declarationLocalNames,
  declaredFunction,
  lazyRouteRowV1,
  lazyRouteTargetSlotV1,
  moduleStatements,
  nodeAtPath,
  resolutionCacheV1,
  resolveSpecifier,
  type ResolutionCacheV1,
  type ResolutionProjectV1,
  type NormNode,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import { routeMatchPathV1 } from "@karst/nf-transform/nf-operations";
import {
  buildDeclIndex,
  canonicalDeclKey,
  declarationReferences,
  isDeclTarget,
  isProjectSpecifier,
  planDeclarationClosure,
  childAt,
  childCount,
  forEachRuntimeChild,
  isRuntimeChild,
  resolveBinding,
  type DeclIndex,
  type DeclKey,
  type DeclNode,
  type DeclarationReference,
} from "@karst/nf-core";
import {
  nativeListRoutesV1,
  nativeRecordRoutesV1,
  type NativeActiveViewRosterEntry,
  type NativeFileRoutePagesV1,
  type NativePreloadExpression,
  type NativeQueryReadRecord,
  type NativeQuerySettlement,
  type NativeRouteRecord,
  type NativeRouteRootOwnerV1,
  type NativeRouterOutput,
  type OptimisticMappingV1,
  type SlotId,
} from "@karst/atlas";
import {
  BoolLit,
  Call,
  ChainCall,
  ChainIndex,
  ChainMember,
  CollectionDecl,
  ComponentDecl,
  CoreActionDecl,
  FuncDecl,
  Ident,
  Index,
  InlineServerCallableDecl,
  Member,
  MethodProp,
  Module,
  NullLit,
  NumLit,
  ObjectLit,
  OptionalChain,
  Prop,
  PropRead,
  RouterDeclaration,
  StrLit,
  Unary,
  VarDecl,
} from "@karst/nf-core/nodes";

import {
  nativeFileRouteRecordV1,
  nativeRouteListV1,
  nativeRouteRecordV1,
} from "./native-record-routes";
import type { NativeSourceLocation } from "./native-compile-provenance";
import type { ServerAnalysisFrameV1 } from "./server-analysis-retention";
import {
  nativeFactsViewOfCompileWitnessV1,
  optimisticMappingsOfCompileWitness,
  type NativeQueryUseSite,
  type NativeRoutePreloadQueryUseSite,
  type NativeRouterQueryCensus,
  type NativeSolidDataCompileWitness,
} from "./native-router-query-census";
import type { ServerOperationArtifactRow } from "./server-operation-derive";

export const NATIVE_ROUTER_TREE_CODE = "KST_DATA_OPERATION_ARTIFACT_INVALID" as const;
export const NATIVE_RENDER_OWNER_SOURCE_CODE = "KST_QUERY_RENDER_OWNER_UNRESOLVED" as const;

/** Authored path ambiguity must refuse before Router silently selects its first branch. */
export class NativeRoutePathCollisionError extends Error {
  readonly code = "KST_SOURCE_OPERATION_INAPPLICABLE";
  readonly fault = "user" as const;
  readonly repair;
  readonly params;
  constructor(readonly fullPath: string) {
    const detail = `route full path ${fullPath} occurs in more than one branch`;
    super(`KST_SOURCE_OPERATION_INAPPLICABLE: ${detail}`);
    this.params = Object.freeze({
      index: 0,
      operation: "route.create",
      reason: "placement",
      detail,
    });
    this.repair = Object.freeze({ id: "fix-source-operation", params: this.params });
  }
}

/** A route preload calls a query with an argument count its source does not accept. */
export class NativeRoutePreloadArityError extends Error {
  readonly code = "KST_ROUTE_PRELOAD_ARGUMENT_COUNT" as const;
  readonly fault = "user" as const;
  readonly params: Readonly<{
    path: string;
    occurrence: string;
    expectedMin: number;
    expectedMax: number | null;
    actual: number;
  }>;
  readonly repair: Readonly<{ id: "fix-args"; params: NativeRoutePreloadArityError["params"] }>;

  constructor(
    path: string,
    occurrence: string,
    expected: { readonly min: number; readonly max: number | null },
    actual: number,
  ) {
    const accepted =
      expected.max === null
        ? `at least ${expected.min}`
        : expected.min === expected.max
          ? `${expected.min}`
          : `${expected.min} to ${expected.max}`;
    super(
      `KST_ROUTE_PRELOAD_ARGUMENT_COUNT: route preload at ${path}:${occurrence} passes ${actual} argument(s) to a query that takes ${accepted}`,
    );
    this.name = "NativeRoutePreloadArityError";
    this.params = Object.freeze({
      path,
      occurrence,
      expectedMin: expected.min,
      expectedMax: expected.max,
      actual,
    });
    this.repair = Object.freeze({ id: "fix-args", params: this.params });
  }
}

export type NativeRenderOwnerSourceErrorReason =
  | "unresolved-render-owner"
  | "ambiguous-render-owner"
  | "multiple-active-instances";

export class NativeRenderOwnerSourceError extends Error {
  readonly code = NATIVE_RENDER_OWNER_SOURCE_CODE;
  readonly fault = "user" as const;
  readonly params: Readonly<{
    reason: NativeRenderOwnerSourceErrorReason;
    path: string;
    start: number;
    end: number;
  }>;
  readonly repair: Readonly<{
    id: "bind-static-render-owner";
    params: NativeRenderOwnerSourceError["params"];
  }>;

  constructor(
    readonly reason: NativeRenderOwnerSourceErrorReason,
    location: NativeSourceLocation,
  ) {
    const params = Object.freeze({
      reason,
      path: location.path,
      start: location.start,
      end: location.end,
    });
    super(
      `${NATIVE_RENDER_OWNER_SOURCE_CODE}: native render owner refused: ${reason} at ${location.path}:${location.start}`,
    );
    this.name = "NativeRenderOwnerSourceError";
    this.params = params;
    this.repair = Object.freeze({ id: "bind-static-render-owner", params });
  }
}

/** The tree projection's output is structural data; Router owns execution and navigation. */
export type NativeRouterRouteClassification = "root" | "layout" | "leaf";
export type NativeRouterReadKind = "route-preload" | "active-key" | "ordinary-revalidation";

export type NativeRouterTreeErrorReason =
  | "malformed-tree"
  | "route-root"
  | "route-cycle"
  | "duplicate-route"
  | "missing-route"
  | "route-ownership"
  | "preload-arguments"
  | "duplicate-read"
  | "missing-query-use"
  | "version-mismatch"
  | "settlement-arguments"
  | "active-view"
  | "construction-closure"
  | "roster-disagreement";

export class NativeRouterTreeError extends Error {
  readonly code = NATIVE_ROUTER_TREE_CODE;
  readonly fault = "system" as const;
  readonly params: Readonly<{
    reason: NativeRouterTreeErrorReason;
    at: string;
  }>;
  readonly repair: Readonly<{
    id: "report-system-fault";
    params: NativeRouterTreeError["params"];
  }>;

  constructor(
    readonly reason: NativeRouterTreeErrorReason,
    readonly at: string,
  ) {
    super(`${NATIVE_ROUTER_TREE_CODE}: native Router tree projection refused: ${reason} at ${at}`);
    this.name = "NativeRouterTreeError";
    this.params = Object.freeze({ reason, at });
    this.repair = Object.freeze({ id: "report-system-fault", params: this.params });
  }
}

function refuse(reason: NativeRouterTreeErrorReason, at: string): never {
  throw new NativeRouterTreeError(reason, at);
}

function refuseRenderOwner(
  reason: NativeRenderOwnerSourceErrorReason,
  use: NativeQueryUseSite,
): never {
  throw new NativeRenderOwnerSourceError(reason, use.sourceUse);
}

function freeze<T extends object>(value: T): T {
  return Object.freeze(value);
}

function freezeList<T>(values: readonly T[]): readonly T[] {
  return Object.freeze([...values]);
}

function sameOccurrence(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function anchorKey(value: NativeRouteAnchorV1): string {
  return `${value.path}\0${value.occurrence.join(".")}`;
}

/** A node of module `path` in a refusal's `at`. */
function at(path: string, occurrence: readonly number[]): string {
  return `${path}:${occurrence.join(".")}`;
}

/** An injective key of a native target (a route's component or preload). */
function targetKey(value: NativeTargetV1): string {
  switch (value.kind) {
    case "package":
      return JSON.stringify(["package", value.package, value.export]);
    case "decl":
      return JSON.stringify(["decl", value.key.modulePath, value.key.localName, value.within]);
    case "site":
      return JSON.stringify(["site", value.path, value.occurrence]);
    case "binding":
      return JSON.stringify([
        "binding",
        value.path,
        value.binding.scope,
        value.binding.binder,
        value.binding.name,
      ]);
    case "unresolved":
      return "unresolved";
  }
}

function sameTarget(left: NativeTargetV1, right: NativeTargetV1): boolean {
  return targetKey(left) === targetKey(right);
}

/** The module holding a target: its declaration's module, or the module of a site. */
function targetPath(value: NativeTargetV1): string | undefined {
  return value.kind === "decl"
    ? value.key.modulePath
    : value.kind === "site"
      ? value.path
      : undefined;
}

/** A declared projection row (`nativeRouteProjectionV1`) whose route object resolved. */
interface RouteRow extends NativeDeclaredRouteRowV1 {
  readonly row: NativeResolvedRouteV1;
}

function routeCallKey(route: RouteRow): string {
  return `${route.modulePath}\0${route.row.call.join(".")}`;
}

function routeRowKey(route: RouteRow): string {
  return `${routeCallKey(route)}\0${anchorKey(route.row.at)}`;
}

function routeParameterNames(path: string): ReadonlySet<string> {
  const names = new Set<string>();
  // Solid Router route contracts use `:name` and `*name` segments. Optional
  // markers are part of the path contract, not the parameter name.
  const segments = path.split("/");
  for (const segment of segments) {
    const match = /^:([A-Za-z_$][A-Za-z0-9_$-]*)(?:[?*])?$/u.exec(segment);
    if (match !== null) names.add(match[1]!);
    const splat = /^\*([A-Za-z_$][A-Za-z0-9_$-]*)$/u.exec(segment);
    if (splat !== null) names.add(splat[1]!);
  }
  return names;
}

/**
 * One read a Router tree derivation made of its project's modules, with what it saw. A frame
 * retains the tree with its reads; a later derivation reuses the tree while every read sees the
 * same value ({@link treeReadsHoldV1}) and the witness rows it joins are equal. A statement read
 * is below module granularity, so it outlives an edit elsewhere in its module.
 */
type TreeReadV1 =
  /** Top-level statement `index` of module `path` by content id; -1 reads the whole module. */
  | Readonly<{ kind: "statement"; path: string; index: number; id: string | null }>
  /** The top-level statement declaring `name` in module `path` (-1 for none). */
  | Readonly<{ kind: "declaration"; path: string; name: string; index: number }>
  | Readonly<{ kind: "owner"; target: NativeTargetV1; value: TreeOwnerV1 | undefined }>
  | Readonly<{ kind: "named-owners"; path: string; name: string; value: readonly NativeOwnerV1[] }>
  | Readonly<{ kind: "render-edges"; path: string; value: NativeRouterRenderEdgePartV1["rows"] }>
  | Readonly<{
      kind: "binding";
      path: string;
      occurrence: readonly number[];
      value: NativeBindingIdentityV1 | null | undefined;
    }>;

type TreeOwnerV1 = Readonly<{ path: string; owner: NativeOwnerV1 }>;

/**
 * What the Router tree reads of the project's modules: every read goes through a method here, so
 * a recorded context ({@link treeContext} `reads`) records all of them.
 */
interface TreeContext {
  /** Project module paths in project order. */
  readonly paths: readonly string[];
  /**
   * Module `path`, read only at the subtree of `occurrence`. Occurrences start at a top-level
   * statement, so that statement covers the read; `[]` reads the whole module.
   */
  moduleAt(path: string, occurrence: readonly number[]): NormNode;
  /** The index of the top-level statement declaring `name` in module `path`, or -1. */
  declarationIndex(path: string, name: string): number;
  /** The function-like owner a component or preload target names, if it names one. */
  ownerOf(target: NativeTargetV1): TreeOwnerV1 | undefined;
  /** Module `path`'s function-like owners named `name`; none outside the project. */
  ownersNamed(path: string, name: string): readonly NativeOwnerV1[];
  /** The binding of the value use at `occurrence` of module `path`. */
  bindingAt(
    path: string,
    occurrence: readonly number[],
  ): NativeBindingIdentityV1 | null | undefined;
  /** Module `path`'s render edges, as owner-key pairs. */
  renderEdges(path: string): NativeRouterRenderEdgePartV1["rows"];
}

/** Module owners keyed by the native target naming them: a pure function of the module's NF. */
type OwnerTargetsV1 = ReadonlyMap<string, NativeOwnerV1>;

/** Each module NF's owner targets by module path (target keys name the path). */
const OWNER_TARGETS = new WeakMap<NormNode, Map<string, OwnerTargetsV1>>();

/** `reads` receives every read the context serves, for a derivation a frame retains. */
function treeContext(
  project: NormProject,
  view: NativeFactsViewV1,
  frame?: ServerAnalysisFrameV1,
  reads?: TreeReadV1[],
): TreeContext {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const file of project.files) {
    if (seen.has(file.path)) refuse("malformed-tree", file.path);
    seen.add(file.path);
    // The view must read exactly the project's NF; occurrences index both.
    if (view.moduleAt(file.path)?.id !== file.nf.id) refuse("malformed-tree", file.path);
    paths.push(file.path);
  }
  const moduleAt = (path: string): NormNode => {
    const module = view.moduleAt(path);
    if (module === undefined || !seen.has(path)) refuse("route-ownership", path);
    return module;
  };
  const ownerTargets = (path: string): OwnerTargetsV1 => {
    const module = moduleAt(path);
    let byPath = OWNER_TARGETS.get(module);
    let owners = byPath?.get(path);
    if (owners !== undefined) return owners;
    // A declaration's whole value names the declaration, so `const Page = () => ...` and
    // `function Page()` are both `Page`.
    const byTarget = new Map<string, NativeOwnerV1>();
    for (const owner of view.owners(path)) {
      if (owner.kind === "module") continue;
      const key = targetKey(nativeTargetAtV1(path, module, owner.occurrence));
      if (!byTarget.has(key)) byTarget.set(key, owner);
    }
    owners = byTarget;
    if (byPath === undefined) OWNER_TARGETS.set(module, (byPath = new Map()));
    byPath.set(path, owners);
    return owners;
  };
  const ownerOf = (target: NativeTargetV1): TreeOwnerV1 | undefined => {
    const path = targetPath(target);
    if (path === undefined || !seen.has(path)) return undefined;
    const owner = ownerTargets(path).get(targetKey(target));
    return owner === undefined ? undefined : Object.freeze({ path, owner });
  };
  return Object.freeze({
    paths: Object.freeze(paths),
    moduleAt(path: string, occurrence: readonly number[]) {
      const module = moduleAt(path);
      if (reads !== undefined) {
        const index = occurrence.length === 0 ? -1 : occurrence[0]!;
        reads.push(
          Object.freeze({ kind: "statement", path, index, id: statementIdV1(module, index) }),
        );
      }
      return module;
    },
    declarationIndex(path: string, name: string) {
      const index = moduleStatements(moduleAt(path) as DeclNode).findIndex((statement) =>
        declarationLocalNames(statement).includes(name),
      );
      reads?.push(Object.freeze({ kind: "declaration", path, name, index }));
      return index;
    },
    ownerOf(target: NativeTargetV1) {
      const value = ownerOf(target);
      reads?.push(Object.freeze({ kind: "owner", target, value }));
      return value;
    },
    ownersNamed(path: string, name: string) {
      const value = seen.has(path)
        ? view.owners(path).filter((row) => row.kind !== "module" && row.name === name)
        : [];
      reads?.push(Object.freeze({ kind: "named-owners", path, name, value }));
      return value;
    },
    bindingAt(path: string, occurrence: readonly number[]) {
      const value = view
        .references(path)
        .find((row) => sameOccurrence(row.occurrence, occurrence))?.binding;
      reads?.push(Object.freeze({ kind: "binding", path, occurrence, value }));
      return value;
    },
    renderEdges(path: string) {
      const value = renderEdgePartV1(view, frame, ownerOf, path).rows;
      reads?.push(Object.freeze({ kind: "render-edges", path, value }));
      return value;
    },
  });
}

/** The content id of top-level statement `index` of `module`; -1 names the module. */
function statementIdV1(module: NormNode, index: number): string | null {
  if (index < 0) return module.id;
  return index < childCount(module) ? childAt(module, index).id : null;
}

/**
 * Whether every read of a retained derivation sees the same value in `context`, an unrecorded
 * context over the current project. A read that refuses now (its module left the project) does
 * not hold.
 */
function treeReadsHoldV1(context: TreeContext, reads: readonly TreeReadV1[]): boolean {
  try {
    for (const read of reads) {
      switch (read.kind) {
        case "statement":
          if (statementIdV1(context.moduleAt(read.path, []), read.index) !== read.id) return false;
          break;
        case "declaration":
          if (context.declarationIndex(read.path, read.name) !== read.index) return false;
          break;
        case "owner":
          if (!sameValueV1(context.ownerOf(read.target), read.value)) return false;
          break;
        case "named-owners":
          if (!sameValueV1(context.ownersNamed(read.path, read.name), read.value)) return false;
          break;
        case "binding":
          if (!sameValueV1(context.bindingAt(read.path, read.occurrence), read.value)) return false;
          break;
        case "render-edges":
          if (!sameValueV1(context.renderEdges(read.path), read.value)) return false;
          break;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function ownerKey(path: string, occurrence: readonly number[]): string {
  return `${path}\0${occurrence.join(".")}`;
}

/** Absolute occurrence of `target` in its module: a declaration statement plus `within`, or a site. */
function targetOccurrence(
  context: TreeContext,
  target: NativeTargetV1,
): readonly number[] | undefined {
  if (target.kind === "site") return target.occurrence;
  if (target.kind !== "decl") return undefined;
  const index = context.declarationIndex(target.key.modulePath, target.key.localName);
  return index < 0 ? undefined : [index, ...target.within];
}

function literalExpression(node: NormNode): NativePreloadExpression | undefined {
  if (StrLit.is(node)) return freeze({ kind: "literal" as const, value: StrLit.value(node) });
  const finite = (value: number): NativePreloadExpression | undefined =>
    Number.isFinite(value)
      ? freeze({ kind: "literal" as const, value: Object.is(value, -0) ? 0 : value })
      : undefined;
  if (NumLit.is(node)) return finite(Number(NumLit.value(node)));
  if (BoolLit.is(node))
    return freeze({ kind: "literal" as const, value: BoolLit.value(node) === "true" });
  if (NullLit.is(node)) return freeze({ kind: "literal" as const, value: null });
  if (Unary.is(node) && (Unary.op(node) === "-" || Unary.op(node) === "+")) {
    const operand: NormNode = Unary.operand(node);
    if (!NumLit.is(operand)) return undefined;
    const value = Number(NumLit.value(operand));
    return finite(Unary.op(node) === "-" ? -value : value);
  }
  return undefined;
}

/** `root.member["member"]?.member`: the occurrence naming the root binding and the member names. */
function staticMemberPath(
  module: NormNode,
  occurrence: readonly number[],
): { readonly root: readonly number[]; readonly members: readonly string[] } | undefined {
  const node = nodeAtPath(module, occurrence);
  if (node === undefined) return undefined;
  if (Ident.is(node)) return { root: occurrence, members: [] };
  // A props read lowers to one `PropRead`; its reference anchors on the node itself.
  if (PropRead.is(node)) return { root: occurrence, members: PropRead.path(node) };
  if (Member.is(node)) {
    const parent = staticMemberPath(module, [...occurrence, Member.slots.object]);
    return parent === undefined
      ? undefined
      : { root: parent.root, members: [...parent.members, Member.name(node)] };
  }
  if (Index.is(node)) {
    const parent = staticMemberPath(module, [...occurrence, Index.slots.object]);
    const key = Index.index(node);
    if (parent === undefined || !StrLit.is(key)) return undefined;
    return { root: parent.root, members: [...parent.members, StrLit.value(key)] };
  }
  if (OptionalChain.is(node)) {
    const base = staticMemberPath(module, [...occurrence, OptionalChain.slots.base]);
    if (base === undefined) return undefined;
    const members = [...base.members];
    for (const segment of OptionalChain.segments(node)) {
      if (ChainMember.is(segment)) {
        members.push(ChainMember.name(segment));
        continue;
      }
      const index: NormNode | undefined = ChainIndex.is(segment)
        ? ChainIndex.index(segment)
        : undefined;
      if (index === undefined || !StrLit.is(index)) return undefined;
      members.push(StrLit.value(index));
    }
    return { root: base.root, members };
  }
  return undefined;
}

/** The argument occurrences of the call at `occurrence` (a `Call`, or an optional call). */
function callArguments(
  module: NormNode,
  occurrence: readonly number[],
): readonly (readonly number[])[] | undefined {
  const node = nodeAtPath(module, occurrence);
  if (node === undefined) return undefined;
  if (Call.is(node)) {
    return Array.from({ length: Call.argCount(node) }, (_, index) => [
      ...occurrence,
      Call.argSlot(node, index),
    ]);
  }
  const segmentAt = OptionalChain.is(node)
    ? [...occurrence, OptionalChain.slots.base + OptionalChain.segmentCount(node)]
    : occurrence;
  const segment = nodeAtPath(module, segmentAt);
  if (segment === undefined || !ChainCall.is(segment)) return undefined;
  return Array.from({ length: ChainCall.argCount(segment) }, (_, index) => [
    ...segmentAt,
    ChainCall.argSlot(segment, index),
  ]);
}

/** A preload argument naming `params.<name>` of the preload function's first parameter. */
function routeParameterExpression(
  context: TreeContext,
  path: string,
  occurrence: readonly number[],
  allowed: ReadonlySet<string>,
  preloadOwner: Readonly<{ path: string; owner: NativeOwnerV1 }> | undefined,
): string | undefined {
  if (preloadOwner === undefined || preloadOwner.path !== path) return undefined;
  const access = staticMemberPath(context.moduleAt(path, occurrence), occurrence);
  if (access === undefined) return undefined;
  const binding = context.bindingAt(path, access.root);
  if (
    binding === null ||
    binding === undefined ||
    binding.kind !== "parameter" ||
    binding.parameterIndex !== 0 ||
    binding.parameterPath === null ||
    !sameOccurrence(binding.owner, preloadOwner.owner.occurrence)
  )
    return undefined;
  const parameter = [...binding.parameterPath, ...access.members];
  if (parameter.length !== 2 || parameter[0] !== "params" || typeof parameter[1] !== "string") {
    return undefined;
  }
  return allowed.has(parameter[1]) ? parameter[1] : undefined;
}

function preloadArguments(
  context: TreeContext,
  sourceUse: NativeRoutePreloadQueryUseSite["sourceUse"],
  /** The preload function of the call's route owner. */
  preloadTarget: NativeTargetV1,
  /** The query use the call reads: its contract decides the argument count. */
  use: { readonly contract: NativeQueryUseSite["contract"] },
  parameterSets: readonly ReadonlySet<string>[],
): readonly NativePreloadExpression[] {
  if (sourceUse.role !== "call") refuse("preload-arguments", sourceUse.path);
  const occurrence = normalizedOccurrenceIndices(sourceUse.occurrencePath);
  const module = context.moduleAt(sourceUse.path, occurrence ?? []);
  const argumentsAt = occurrence === undefined ? undefined : callArguments(module, occurrence);
  if (argumentsAt === undefined)
    refuse("preload-arguments", `${sourceUse.path}:${sourceUse.occurrencePath}`);
  const allowed = new Set<string>(parameterSets[0]);
  for (const parameterSet of parameterSets.slice(1)) {
    for (const name of [...allowed]) {
      if (!parameterSet.has(name)) allowed.delete(name);
    }
  }
  if (transportTupleArityRefuses(use.contract.arguments, argumentsAt.length)) {
    throw new NativeRoutePreloadArityError(
      sourceUse.path,
      sourceUse.occurrencePath,
      queryArity(use),
      argumentsAt.length,
    );
  }
  if (preloadTarget.kind === "unresolved")
    refuse("route-ownership", `${sourceUse.path}:${sourceUse.occurrencePath}`);
  const preloadOwner = context.ownerOf(preloadTarget);
  const result: NativePreloadExpression[] = [];
  for (const argument of argumentsAt) {
    const unwrapped = peelOccurrenceV1(module, argument);
    const node = nodeAtPath(module, unwrapped);
    const literal = node === undefined ? undefined : literalExpression(node);
    if (literal !== undefined) {
      result.push(literal);
      continue;
    }
    const parameter = routeParameterExpression(
      context,
      sourceUse.path,
      unwrapped,
      allowed,
      preloadOwner,
    );
    if (parameter !== undefined) {
      result.push(freeze({ kind: "route-param" as const, name: parameter }));
      continue;
    }
    refuse("preload-arguments", at(sourceUse.path, argument));
  }
  return freezeList(result);
}

interface RouteEntry {
  /** The authored route row; null for a generated root or a file route. */
  readonly route: RouteRow | null;
  /** The file route (page, layout or the root outlet) under file pages; else null. */
  readonly file: NativeFileRouteRowV1 | null;
  readonly routePath: string;
  /** Identity of this route occurrence in the authored tree. */
  readonly key: string;
  readonly sourceSlot: SlotId | null;
  readonly occurrencePath: readonly number[];
  readonly preloadOwnerSlot: SlotId | null;
  routeId: string;
  parentRouteId: string | undefined;
  preloadSiteId: string | undefined;
  readonly componentTarget: NativeTargetV1 | null;
  readonly children: RouteEntry[];
}

/**
 * The projection's declared rows: module by module, then each call's rows in route-array order.
 * File pages have none: their tree is `buildFileRoutes`.
 */
function routeRows(
  routing: NativeRouteRoutingInputV1,
  projection: NativeRouteProjectionV1,
): readonly RouteRow[] {
  if (nativeRouteFilePagesV1(routing)) {
    if (projection.owner?.kind !== "file-routes") refuseFileRoutesV1(routing, projection);
    return Object.freeze([]);
  }
  const all = projection.rows as readonly NativeDeclaredRouteRowV1[];
  const unresolved = all.find(({ row }) => row.kind === "unresolved");
  if (unresolved !== undefined && unresolved.row.kind === "unresolved") {
    refuse(
      unresolved.row.reason === "cycle" ? "route-cycle" : "route-root",
      at(unresolved.row.at.path, unresolved.row.at.occurrence),
    );
  }
  const rows: RouteRow[] = [];
  for (const route of all) {
    const { row } = route;
    if (row.kind !== "route") continue;
    // A route whose path is not one static string. An absent path is Router's pathless "" (a
    // layout contributing no segment).
    if (row.routePath === null) refuse("route-root", at(row.at.path, row.at.occurrence));
    if (
      row.preload !== null &&
      (row.preload.target === null || row.preload.target.kind === "unresolved")
    ) {
      refuse("route-ownership", at(row.at.path, row.at.occurrence));
    }
    rows.push(route as RouteRow);
  }
  // Keep the route-array order: child order is part of the native Router tree even though the
  // sidecar's flat route collection is canonicalized by route id below.
  return Object.freeze(rows);
}

function routeIdFor(
  entry: Pick<RouteEntry, "routePath" | "sourceSlot" | "occurrencePath" | "preloadOwnerSlot">,
  parentRouteId: string | undefined,
): string {
  // Only normalized coordinates independently reconstructed by the client are
  // identity-bearing. Original source offsets remain service-side evidence.
  return `route:${encodeURIComponent(
    JSON.stringify([
      "v2",
      parentRouteId ?? null,
      entry.routePath,
      entry.sourceSlot,
      entry.occurrencePath,
      entry.preloadOwnerSlot,
    ]),
  )}`;
}

export interface NativeRouterPreloadCall {
  readonly queryUseSiteId: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly sourceServerReferenceId: string;
  readonly arguments: readonly NativePreloadExpression[];
}

/** One native preload function after authored and generated calls are joined. */
export interface NativeRouterPreloadFunction {
  readonly preloadSiteId: string;
  readonly routeId: string;
  readonly authoredTarget: NativeTargetV1;
  readonly generatedCalls: readonly NativeRouterPreloadCall[];
  readonly composition: "authored-and-generated";
}

/**
 * The declaration Router renders for one route occurrence. `none` has no component property;
 * `unbound` names a component no project declaration slot identifies (inline, nested or unresolved),
 * or one the route facts cannot see (a spread or computed key may carry `component`).
 */
export type NativeRouterRouteComponent =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "unbound" }>
  | Readonly<{ kind: "declaration"; slot: SlotId }>;

export interface NativeRouterTreeNode extends NativeRouteRecord {
  readonly classification: NativeRouterRouteClassification;
  readonly component: NativeRouterRouteComponent;
  /** The route declares a `search` schema; Router passes this level validated search. */
  readonly declaresSearch: boolean;
  /**
   * The image's Router may run authored `matchFilters` for this route: the object declares them, or
   * a spread or computed key may. The sealed tree carries no filters, so a Router built from it can
   * select a different branch than the image's Router.
   */
  readonly matchFilters: boolean;
  /**
   * The collection whose record page this route is: its literal `info.record`. Admission
   * refuses a non-literal one (KST_ROUTE_RECORD_NOT_STATIC) and a full path whose one parameter is not `:id` or a unique text field (KST_ROUTE_RECORD_PATH_INVALID).
   */
  readonly record?: string;
  /** The collection whose list page this route is: its string literal `info.list` (`nativeRouteListV1`). */
  readonly list?: string;
  /** The authored route object literal; null for a generated root. */
  readonly source: NativeRouteAnchorV1 | null;
  readonly componentTarget: NativeTargetV1 | null;
  readonly authoredPreloadTarget: NativeTargetV1 | null;
  readonly generatedPreload: NativeRouterPreloadFunction | null;
  readonly children: readonly NativeRouterTreeNode[];
}

export interface NativeRouterTreeEmission {
  readonly kind: "native-router-tree";
  readonly root: NativeRouterTreeNode;
  readonly routes: readonly NativeRouterTreeNode[];
  readonly preloadFunctions: readonly NativeRouterPreloadFunction[];
}

export interface NativeRouterReadClassification {
  readonly classification: NativeRouterReadKind;
  readonly read: NativeQueryReadRecord;
  /** The exact authored route occurrence that owns this use, or empty for an inactive generated-root use. */
  readonly ownerRouteIds: readonly string[];
  readonly activeLeafRouteIds: readonly string[];
}

export interface NativeQueryRosterEntry {
  readonly queryUseSiteId: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly ownerRouteIds: readonly string[];
  readonly arguments: readonly NativePreloadExpression[];
  readonly settlement: NativeQuerySettlement;
}

export interface NativeRouterTreeProjection {
  /** Exact generated-module input; the client emitter must consume this. */
  readonly emission: NativeRouterTreeEmissionPlan;
  readonly tree: NativeRouterTreeEmission;
  readonly routes: readonly NativeRouteRecord[];
  readonly reads: readonly NativeQueryReadRecord[];
  readonly activeView: readonly NativeActiveViewRosterEntry[];
  readonly classifications: readonly NativeRouterReadClassification[];
  /** The exact rows the generated server side will execute. */
  readonly serverRoster: readonly NativeQueryRosterEntry[];
  /** The exact rows the generated client side will consume. */
  readonly clientRoster: readonly NativeQueryRosterEntry[];
  /** Complete server-side route-preload/active-key runner roster. */
  readonly serverPreloadRoster: readonly NativeQueryRosterEntry[];
  /** Route-preload-only subset, exposed for the native preload emitter. */
  readonly routePreloadRoster: readonly NativeQueryRosterEntry[];
  /** Complete client query roster; it must equal `serverPreloadRoster`. */
  readonly clientQueryRoster: readonly NativeQueryRosterEntry[];
}

export interface NativeRouterQueryReferenceEmissionPlan {
  readonly querySiteId: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly sourceServerReferenceId: string;
  readonly modulePath: string;
  readonly exportName: string;
  /** A component-scoped declaration's NF path (`NativeRouterQueryRecord`). */
  readonly declarationOccurrencePath?: string;
  readonly routerKey: string;
  readonly contract: NativeQueryUseSite["contract"];
}

export interface NativeRouterPreloadCallEmissionPlan {
  readonly queryUseSiteId: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly queryModulePath: string;
  readonly queryExportName: string;
  readonly ownerSlot: SlotId;
  readonly sourceUse: Omit<NativeQueryUseSite["sourceUse"], "role"> & { readonly role: "call" };
  readonly arguments: readonly NativePreloadExpression[];
}

export interface NativeRouterComponentEmissionPlan {
  readonly localName: string | null;
  /** Module-scope declaration whose route object contains this component property. */
  readonly containerSlot: SlotId;
  readonly slot: SlotId;
}

/**
 * The generated manifest of a file-routes owner: the image's bound page structure and, per page in
 * manifest order, the component slot its default export names and the declaration slot of its
 * `route` configuration (null without one).
 */
export interface NativeRouterFilePagesEmissionPlan {
  readonly structure: NativeFileRoutePagesV1;
  readonly pages: readonly Readonly<{
    routeId: string;
    component: SlotId;
    config: SlotId | null;
  }>[];
}

export interface NativeRouterTreeEmissionPlan {
  /** True when the emitted tree owns a generated `/` root (a file-routes root outlet is one). */
  readonly syntheticRoot: boolean;
  /**
   * The page-tree owner: the authored `createRouter` table declaration, the authored file-routes
   * Router declaration whose `fileRoutes(pageRoutes)` reads the generated manifest, or the
   * generated single-entry root over the client entry.
   */
  readonly owner: NativeRouteRootOwnerV1;
  /** Present exactly for a file-routes owner. */
  readonly filePages?: NativeRouterFilePagesEmissionPlan;
  readonly queryReferences: readonly NativeRouterQueryReferenceEmissionPlan[];
  readonly authoredRouteSourceSlots: readonly SlotId[];
  readonly authoredPreloadOwnerSlots: readonly SlotId[];
  readonly preloadCalls: readonly NativeRouterPreloadCallEmissionPlan[];
  readonly components: readonly NativeRouterComponentEmissionPlan[];
}

export interface DeriveNativeRouterTreeInput {
  /** Canonical pre-lowering NF the route rows and query carriers name occurrences in. */
  readonly project: NormProject;
  /** The native-fact view over `project`'s NF. */
  readonly view: NativeFactsViewV1;
  readonly queryCensus: NativeRouterQueryCensus;
  readonly serverReferences: NativeSolidDataCompileWitness["serverReferences"];
  readonly serverOperations: readonly ServerOperationArtifactRow[];
  /** Exact route-preload query carriers. The route tree consumes these rows, never rediscovering calls. */
  readonly routePreloadQueries: readonly NativeRoutePreloadQueryUseSite[];
  /** Canonical client entry when the source has no authored Router tree. */
  readonly generatedRootEntrySlot?: SlotId;
  /**
   * The project's optimistic mappings. A component read of a query one of them names must trace
   * to one active instance; any other untraceable component read is `ordinary-revalidation`.
   */
  readonly optimisticMappings: readonly OptimisticMappingV1[];
  /** Retained module contributions under exact context/NF/read keys. */
  readonly frame?: ServerAnalysisFrameV1;
  /** The snapshot's routing and file-route inventory (`NO_ROUTE_DIRECTORY_V1` without one). */
  readonly routing: NativeRouteRoutingInputV1;
  /** The shared route projection of exactly `project`'s modules under `routing`. */
  readonly routes: NativeRouteProjectionV1;
}

export interface DeriveNativeRouterTreeFromWitnessInput {
  readonly witness: NativeSolidDataCompileWitness;
  readonly generatedRootEntrySlot?: SlotId;
  readonly frame?: ServerAnalysisFrameV1;
}

interface BuiltRoutes {
  readonly entries: readonly RouteEntry[];
  readonly root: RouteEntry;
  readonly syntheticRoot: boolean;
  readonly parentById: ReadonlyMap<string, string | undefined>;
}

function buildRoutes(context: TreeContext, rows: readonly RouteRow[]): BuiltRoutes {
  const usedIds = new Set<string>();
  const usedRows = new Set<RouteRow>();
  const allEntries: RouteEntry[] = [];
  // Child rows by their anchor, call and parent anchor, each list in route-row-key order.
  const childRowKey = (at: string, call: string, parent: string): string =>
    `${at}\0${call}\0${parent}`;
  const childRows = new Map<string, RouteRow[]>();
  for (const candidate of rows) {
    if (candidate.row.parent === null) continue;
    const key = childRowKey(
      anchorKey(candidate.row.at),
      routeCallKey(candidate),
      anchorKey(candidate.row.parent),
    );
    const list = childRows.get(key);
    if (list === undefined) childRows.set(key, [candidate]);
    else list.push(candidate);
  }
  for (const list of childRows.values()) {
    list.sort((left, right) => canonicalBytewiseCompare(routeRowKey(left), routeRowKey(right)));
  }
  const rowsForChild = (parent: RouteRow, location: NativeRouteAnchorV1): RouteRow | undefined =>
    childRows
      .get(childRowKey(anchorKey(location), routeCallKey(parent), anchorKey(parent.row.at)))
      ?.find((candidate) => !usedRows.has(candidate));

  const makeEntry = (
    route: RouteRow,
    occurrenceKey: string,
    occurrencePath: readonly number[],
  ): RouteEntry => {
    if (usedRows.has(route)) refuse("duplicate-route", occurrenceKey);
    const { row } = route;
    const entry: RouteEntry = {
      route,
      file: null,
      routePath: row.routePath!,
      key: occurrenceKey,
      sourceSlot: routeContainerSlot(context, row.at),
      occurrencePath: freezeList([...occurrencePath]),
      preloadOwnerSlot:
        row.preload === null ? null : declarationContainerSlot(context, row.preload.target!),
      routeId: "",
      parentRouteId: undefined,
      preloadSiteId: undefined,
      componentTarget: row.component,
      children: [],
    };
    usedRows.add(route);
    allEntries.push(entry);
    for (const [index, childLocation] of row.childRoutes.entries()) {
      const child = rowsForChild(route, childLocation);
      if (child === undefined) refuse("missing-route", `${entry.key}:child:${index}`);
      entry.children.push(
        makeEntry(child, `${entry.key}\0child:${index}`, [...occurrencePath, index]),
      );
    }
    return entry;
  };

  const rootRows = rows.filter((route) => route.row.parent === null);
  if (rows.length > 0 && rootRows.length === 0) refuse("route-root", "routes");
  const authoredRoots = rootRows.map((route, index) =>
    makeEntry(route, `${routeRowKey(route)}\0root:${index}`, [index]),
  );
  const paths = new Map<string, readonly RouteEntry[]>();
  const checkPaths = (
    entry: RouteEntry,
    parentPath: string,
    ancestors: readonly RouteEntry[],
  ): void => {
    const fullPath = `/${[parentPath, entry.routePath]
      .flatMap((path) => path.split("/"))
      .filter(Boolean)
      .join("/")}`;
    const matchPath = routeMatchPathV1(fullPath);
    const existing = paths.get(matchPath) ?? [];
    // A pathless layout and its index child belong to one branch and render together.
    // Equal paths in separate branches compete in Router and silently shadow one another.
    if (existing.some((other) => !ancestors.includes(other)))
      throw new NativeRoutePathCollisionError(fullPath);
    paths.set(matchPath, [...existing, entry]);
    for (const child of entry.children) checkPaths(child, fullPath, [...ancestors, entry]);
  };
  for (const entry of authoredRoots) checkPaths(entry, "", []);
  if (usedRows.size !== rows.length) {
    const leftover = rows.find((route) => !usedRows.has(route));
    refuse("missing-route", leftover === undefined ? "routes" : routeRowKey(leftover));
  }

  const assignIds = (entry: RouteEntry, parentRouteId: string | undefined): void => {
    const routeId = routeIdFor(entry, parentRouteId);
    if (usedIds.has(routeId)) refuse("duplicate-route", routeId);
    usedIds.add(routeId);
    entry.routeId = routeId;
    entry.parentRouteId = parentRouteId;
    entry.preloadSiteId =
      entry.route === null || entry.route.row.preload === null
        ? undefined
        : `preload:${encodeURIComponent(JSON.stringify([routeId, entry.preloadOwnerSlot]))}`;
    for (const child of entry.children) assignIds(child, routeId);
  };
  let syntheticRoot = false;
  let root: RouteEntry;
  if (authoredRoots.length === 1) {
    root = authoredRoots[0]!;
    assignIds(root, undefined);
  } else {
    syntheticRoot = true;
    root = {
      route: null,
      file: null,
      // No authored route: the generated root renders the entry on every path. Over several
      // authored roots it is a `/` layout whose children match.
      routePath: authoredRoots.length === 0 ? NATIVE_GENERATED_ROOT_PATH_V1 : "/",
      key: `<generated>\0root\0${authoredRoots.map((entry) => entry.key).join("\0")}`,
      sourceSlot: null,
      occurrencePath: freezeList([]),
      preloadOwnerSlot: null,
      routeId: "",
      parentRouteId: undefined,
      preloadSiteId: undefined,
      componentTarget: null,
      children: authoredRoots,
    };
    assignIds(root, undefined);
  }

  const parentById = new Map<string, string | undefined>();
  parentById.set(root.routeId, undefined);
  for (const entry of allEntries) parentById.set(entry.routeId, entry.parentRouteId);
  // Check every parent chain before any generated read can reference it.
  for (const id of parentById.keys()) {
    const seen = new Set<string>();
    let cursor: string | undefined = id;
    while (cursor !== undefined) {
      if (seen.has(cursor)) refuse("route-cycle", id);
      seen.add(cursor);
      cursor = parentById.get(cursor);
    }
  }
  return {
    entries: Object.freeze(allEntries),
    root,
    syntheticRoot,
    parentById,
  };
}

/** The preload a route row declares: its route object's, or its file configuration's. */
function entryPreload(entry: RouteEntry): NativeFileRouteRowV1["row"]["preload"] {
  return entry.route?.row.preload ?? entry.file?.row.preload ?? null;
}

/**
 * The file-routes tree: the projection's rows with their ids, parents and
 * manifest order. The root outlet is the synthetic `/` root the generated Router mounts
 * `fileRoutes(pageRoutes)` under; each page or layout renders its default export and spreads its
 * `route` configuration, the row's source slot. Path conflicts were refused by the inventory.
 */
function buildFileRoutes(
  context: TreeContext,
  routing: NativeRouteRoutingInputV1,
  projection: NativeRouteProjectionV1,
): BuiltRoutes {
  if (
    projection.owner?.kind !== "file-routes" ||
    nativeFileRouteDiagnosticsV1(routing, projection).length > 0
  ) {
    refuseFileRoutesV1(routing, projection);
  }
  const byId = new Map<string, RouteEntry>();
  const entries: RouteEntry[] = [];
  for (const projected of projection.rows) {
    if (projected.source.kind !== "file" || projected.row.kind !== "file-route")
      refuse("malformed-tree", "file-routes");
    const file = projected as NativeFileRouteRowV1;
    const { source, row } = file;
    const preload = row.preload;
    if (preload !== null && (preload.target === null || preload.target.kind === "unresolved")) {
      refuse("route-ownership", source.file);
    }
    const preloadOwnerSlot =
      preload === null ? null : declarationContainerSlot(context, preload.target!);
    const entry: RouteEntry = {
      route: null,
      file,
      routePath: row.routePath,
      key: row.routeId,
      sourceSlot: source.config === null ? null : routeContainerSlot(context, source.config),
      occurrencePath: freezeList([]),
      preloadOwnerSlot,
      routeId: row.routeId,
      parentRouteId: row.parentId ?? undefined,
      preloadSiteId:
        preload === null
          ? undefined
          : `preload:${encodeURIComponent(JSON.stringify([row.routeId, preloadOwnerSlot]))}`,
      componentTarget: row.component,
      children: [],
    };
    if (byId.has(row.routeId)) refuse("duplicate-route", row.routeId);
    byId.set(row.routeId, entry);
    if (row.parentId !== null) entries.push(entry);
  }
  const root =
    projection.rows[0] === undefined
      ? undefined
      : byId.get(
          projection.rows[0].row.kind === "file-route" ? projection.rows[0].row.routeId : "",
        );
  if (root === undefined || root.parentRouteId !== undefined || root.file?.source.role !== "outlet")
    refuse("route-root", "file-routes");
  const parentById = new Map<string, string | undefined>();
  for (const entry of byId.values()) {
    parentById.set(entry.routeId, entry.parentRouteId);
    for (const child of entry.file!.row.children) {
      const target = byId.get(child);
      if (target === undefined || target.parentRouteId !== entry.routeId)
        refuse("missing-route", child);
      entry.children.push(target);
    }
  }
  return { entries: Object.freeze(entries), root, syntheticRoot: true, parentById };
}

function routeRecord(entry: RouteEntry): NativeRouteRecord {
  return freeze({
    routeId: entry.routeId,
    ...(entry.parentRouteId === undefined ? {} : { parentRouteId: entry.parentRouteId }),
    pathContract: entry.routePath,
    ...(entry.preloadSiteId === undefined ? {} : { preloadSiteId: entry.preloadSiteId }),
  });
}

interface RouteObjectFacts {
  readonly component: NativeRouterRouteComponent;
  readonly matchFilters: boolean;
  readonly record?: string;
  readonly list?: string;
}

/** The route object literal a route row anchors on. */
function routeObject(context: TreeContext, location: NativeRouteAnchorV1) {
  const node = nodeAtPath(
    context.moduleAt(location.path, location.occurrence),
    location.occurrence,
  );
  if (node === undefined || !ObjectLit.is(node))
    refuse("route-ownership", at(location.path, location.occurrence));
  return node;
}

/** Whether the route object has a property (or method) keyed `name`. */
function hasProperty(object: ReturnType<typeof routeObject>, name: string): boolean {
  return ObjectLit.properties(object).some(
    (property) =>
      (Prop.is(property) && Prop.key(property) === name) ||
      (MethodProp.is(property) && MethodProp.key(property) === name),
  );
}

/** The declaration slot of a component target: its function-like owner's name in the owner's module. */
function componentSlot(context: TreeContext, target: NativeTargetV1): SlotId | null | undefined {
  const owner = context.ownerOf(target);
  if (owner === undefined) return undefined;
  return owner.owner.name === null ? null : (`${owner.path}#${owner.owner.name}` as SlotId);
}

/**
 * The collections a route row declares itself the record page of, its literal `info.record`
 * (admission refuses a non-literal one, KST_ROUTE_RECORD_NOT_STATIC, and a full path whose one parameter is not `:id` or a unique text field,
 * KST_ROUTE_RECORD_PATH_INVALID), and the list page of, its string literal `info.list` on a leaf route with a component
 * (a layout or a parent without one is no page; its `info.list` is ignored).
 */
function routeRecordOf(
  context: TreeContext,
  entry: RouteEntry,
): Readonly<{ record?: string; list?: string }> {
  if (entry.route === null) return {};
  const module = context.moduleAt(entry.route.row.at.path, entry.route.row.at.occurrence);
  const declared = nativeRouteRecordV1(module, entry.route.row.at.occurrence);
  const page =
    entry.children.length === 0 &&
    hasProperty(routeObject(context, entry.route.row.at), "component");
  const list = page ? nativeRouteListV1(module, entry.route.row.at.occurrence) : undefined;
  return {
    ...(declared.kind === "literal" ? { record: declared.record } : {}),
    ...(list === undefined ? {} : { list }),
  };
}

/**
 * A normalized project's record and list routes as its native Router serves them, for a consumer
 * that holds accepted source but no compile witness (native eject): the same route tree, child
 * order and `nativeRecordRoutesV1` / `nativeListRoutesV1` lookups the image's native rows carry. `project.files` must be in
 * the order the gate derives the project in.
 */
export function nativeRecordRoutesOfProjectV1(
  project: NormProject,
  routing: RoutingConfigurationV1 | undefined,
): Readonly<{
  records: ReadonlyMap<string, readonly string[]>;
  lists: ReadonlyMap<string, readonly string[]>;
}> {
  const view = nativeFactsViewV1({
    files: project.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
  const context = treeContext(project, view);
  // The result is keyed by full path: file-route ids stay internal to this derivation, so any
  // fixed project scope serves.
  const routingInput = nativeRouteRoutingOfProjectV1(view, context.paths, routing, "record-routes");
  const projection = nativeRouteProjectionV1({ view, paths: context.paths, ...routingInput });
  const routes: NativeRouterOutput["routes"][number][] = [];
  if (projection.owner?.kind === "file-routes") {
    // File rows name their configuration object; a page is a leaf row with a default export.
    for (const { source, row } of projection.rows) {
      if (row.kind !== "file-route" || source.kind !== "file") continue;
      const module =
        source.config === null
          ? undefined
          : context.moduleAt(source.config.path, source.config.occurrence);
      const declared =
        module === undefined
          ? undefined
          : nativeFileRouteRecordV1(module, source.config!.occurrence);
      // Record admission refuses this (KST_ROUTE_RECORD_NOT_STATIC) before a revision is accepted.
      if (declared?.kind === "non-literal") refuse("malformed-tree", source.config!.path);
      const list =
        module === undefined || row.children.length > 0 || source.component === null
          ? undefined
          : nativeRouteListV1(module, source.config!.occurrence);
      routes.push(
        freeze({
          routeId: row.routeId,
          pathContract: row.routePath,
          children: row.children,
          preloadQueryUseSiteIds: freezeList([]),
          ...(declared?.kind === "literal" ? { record: declared.record } : {}),
          ...(list === undefined ? {} : { list }),
        }),
      );
    }
    const router = freeze({ rootRouteId: routes[0]!.routeId, routes: freezeList(routes) });
    return freeze({ records: nativeRecordRoutesV1(router), lists: nativeListRoutesV1(router) });
  }
  const built = buildRoutes(context, routeRows(routingInput, projection));
  const recordRows = (entry: RouteEntry): void => {
    routes.push(
      freeze({
        routeId: entry.routeId,
        pathContract: entry.routePath,
        children: freezeList(entry.children.map((child) => child.routeId)),
        preloadQueryUseSiteIds: freezeList([]),
        ...routeRecordOf(context, entry),
      }),
    );
    for (const child of entry.children) recordRows(child);
  };
  recordRows(built.root);
  const router = freeze({ rootRouteId: built.root.routeId, routes: freezeList(routes) });
  return freeze({ records: nativeRecordRoutesV1(router), lists: nativeListRoutesV1(router) });
}

function routeObjectResolver(
  context: TreeContext,
  routes: BuiltRoutes,
  generatedRootEntrySlot: SlotId | undefined,
): (entry: RouteEntry) => RouteObjectFacts {
  const none = freeze({ kind: "none" as const });
  const unbound = freeze({ kind: "unbound" as const });
  return (entry) => {
    if (entry === routes.root && routes.syntheticRoot) {
      return freeze({
        matchFilters: false,
        component:
          routes.entries.length === 0 && generatedRootEntrySlot !== undefined
            ? freeze({ kind: "declaration" as const, slot: generatedRootEntrySlot })
            : none,
      });
    }
    if (entry.file !== null) return fileRouteObjectFacts(context, entry);
    if (entry.route === null) refuse("route-ownership", entry.key);
    const object = routeObject(context, entry.route.row.at);
    const record = routeRecordOf(context, entry);
    // A spread (`...base`) or a computed key (`["component"]`) may carry any property the route
    // facts do not read: `component`, `search` or `matchFilters`. The level's render, args and
    // matching are unknowable, so streamed navigation never covers it.
    if (
      ObjectLit.properties(object).some(
        (property) => !Prop.is(property) && !MethodProp.is(property),
      )
    ) {
      return freeze({ component: unbound, matchFilters: true, ...record });
    }
    // `matchFilters` are authored matching code (functions, RegExps, enums) that a Router over the
    // sealed tree cannot run; `uiRoutesStreamableV1` keeps the whole project off streamed navigation.
    const matchFilters = hasProperty(object, "matchFilters");
    const target = entry.componentTarget;
    if (target !== null) {
      const slot = componentSlot(context, target);
      return freeze({
        matchFilters,
        ...record,
        component:
          slot === undefined || slot === null
            ? unbound
            : freeze({ kind: "declaration" as const, slot }),
      });
    }
    // A component expression the route facts do not resolve (a call, an unbound name) is still a
    // component.
    return freeze({
      matchFilters,
      ...record,
      component: hasProperty(object, "component") ? unbound : none,
    });
  };
}

/**
 * A page or layout's route facts. `fileRoutes` replaces `component`, `path` and `children` of the
 * spread configuration, so only `matchFilters` and `info` are read from it; the component is the
 * page's default export.
 */
function fileRouteObjectFacts(context: TreeContext, entry: RouteEntry): RouteObjectFacts {
  const { source, row } = entry.file!;
  const config = source.config;
  const module = config === null ? undefined : context.moduleAt(config.path, config.occurrence);
  const declared =
    module === undefined ? undefined : nativeFileRouteRecordV1(module, config!.occurrence);
  const list =
    module === undefined || row.children.length > 0 || source.component === null
      ? undefined
      : nativeRouteListV1(module, config!.occurrence);
  const record = {
    ...(declared?.kind === "literal" ? { record: declared.record } : {}),
    ...(list === undefined ? {} : { list }),
  };
  const matchFilters = config !== null && hasProperty(routeObject(context, config), "matchFilters");
  const slot =
    entry.componentTarget === null ? undefined : componentSlot(context, entry.componentTarget);
  return freeze({
    matchFilters,
    ...record,
    component:
      slot === undefined || slot === null
        ? freeze({ kind: "unbound" as const })
        : freeze({ kind: "declaration" as const, slot }),
  });
}

function routeNode(
  entry: RouteEntry,
  preloadByRoute: ReadonlyMap<string, NativeRouterPreloadFunction>,
  objectOf: (entry: RouteEntry) => RouteObjectFacts,
): NativeRouterTreeNode {
  const children = entry.children.map((child) => routeNode(child, preloadByRoute, objectOf));
  const isRoot = entry.parentRouteId === undefined;
  const classification: NativeRouterRouteClassification = isRoot
    ? "root"
    : children.length === 0
      ? "leaf"
      : "layout";
  const record = routeRecord(entry);
  const object = objectOf(entry);
  const row = entry.route?.row;
  const at = row?.at ?? entry.file?.source.config ?? undefined;
  return freeze({
    ...record,
    classification,
    component: object.component,
    declaresSearch: row?.declaresSearch ?? entry.file?.row.declaresSearch ?? false,
    matchFilters: object.matchFilters,
    ...(object.record === undefined ? {} : { record: object.record }),
    ...(object.list === undefined ? {} : { list: object.list }),
    source:
      at === undefined ? null : freeze({ path: at.path, occurrence: freezeList(at.occurrence) }),
    componentTarget: entry.componentTarget,
    authoredPreloadTarget: entryPreload(entry)?.target ?? null,
    generatedPreload: preloadByRoute.get(entry.routeId) ?? null,
    children: freezeList(children),
  });
}

function queryById(
  census: NativeRouterQueryCensus,
): ReadonlyMap<string, NativeRouterQueryCensus["queries"][number]> {
  const rows = new Map<string, NativeRouterQueryCensus["queries"][number]>();
  for (const query of census.queries) {
    if (rows.has(query.queryId)) refuse("malformed-tree", query.queryId);
    rows.set(query.queryId, query);
  }
  return rows;
}

/** The argument counts a query's source accepts, for a refusal: `max` is null for a rest parameter. */
interface QueryArity {
  readonly min: number;
  readonly max: number | null;
}

function queryArity(use: { readonly contract: NativeQueryUseSite["contract"] }): QueryArity {
  const { elements, optionalFrom, rest } = use.contract.arguments;
  if (!Array.isArray(elements)) refuse("malformed-tree", "query contract arguments");
  return { min: optionalFrom ?? elements.length, max: rest === undefined ? elements.length : null };
}

/**
 * Render edges between function-like owners, by owner key: a returned JSX tag or returned direct
 * call of an owner naming another owner. Edges to anything else are dropped.
 */
function renderGraph(context: TreeContext): ReadonlyMap<string, readonly string[]> {
  const edges = new Map<string, string[]>();
  for (const path of context.paths) {
    for (const [key, target] of context.renderEdges(path)) {
      const rows = edges.get(key) ?? [];
      rows.push(target);
      edges.set(key, rows);
    }
  }
  return edges;
}

/** One module's render edges and the modules they read, as the restart snapshot stores them. */
export interface NativeRouterRenderEdgePartV1 {
  readonly rows: readonly (readonly [string, string])[];
  readonly reads: readonly string[];
}

function renderEdgePartV1(
  view: NativeFactsViewV1,
  frame: ServerAnalysisFrameV1 | undefined,
  ownerOf: (target: NativeTargetV1) => TreeOwnerV1 | undefined,
  path: string,
): NativeRouterRenderEdgePartV1 {
  const derive = () => {
    const rows: Array<readonly [string, string]> = [];
    const reads = new Set(view.reads(path));
    for (const edge of view.renderEdges(path)) {
      const targetModule = targetPath(edge.target);
      if (targetModule !== undefined) reads.add(targetModule);
      const target = ownerOf(edge.target);
      if (target === undefined) continue;
      rows.push(
        Object.freeze([
          ownerKey(path, edge.owner),
          ownerKey(target.path, target.owner.occurrence),
        ] as const),
      );
    }
    for (const read of view.reads(path)) reads.add(read);
    return {
      value: Object.freeze({ rows: Object.freeze(rows), reads: Object.freeze([...reads]) }),
      reads,
      bytes: 128 + rows.length * 128,
    };
  };
  if (frame === undefined) return derive().value;
  const restored = frame.restored(path) as NativeRouterRenderEdgePartV1 | undefined;
  return restored === undefined
    ? frame.part(path, "router-render-edges", "", derive)
    : frame.adopt(path, "router-render-edges", "", {
        value: restored,
        reads: restored.reads,
        bytes: 128 + restored.rows.length * 128,
      });
}

/** The render edges of the witness's modules by path, through `frame`'s retained parts. */
export function nativeRouterRenderEdgePartsOfWitnessV1(
  witness: NativeSolidDataCompileWitness,
  frame: ServerAnalysisFrameV1 | undefined,
): readonly (readonly [string, NativeRouterRenderEdgePartV1])[] {
  const view = nativeFactsViewOfCompileWitnessV1(witness);
  const context = treeContext(witness.project, view, frame);
  return context.paths.map(
    (path) => [path, renderEdgePartV1(view, frame, context.ownerOf, path)] as const,
  );
}

/** The owner named `name` in module `path`, refusing an absent or ambiguous one. */
function namedOwner(context: TreeContext, slot: string, use: NativeQueryUseSite): string {
  const separator = slot.indexOf("#");
  const path = slot.slice(0, separator);
  const name = slot.slice(separator + 1);
  const owners = context.ownersNamed(path, name);
  if (owners.length === 0) refuseRenderOwner("unresolved-render-owner", use);
  if (owners.length !== 1) refuseRenderOwner("ambiguous-render-owner", use);
  return ownerKey(path, owners[0]!.occurrence);
}

/**
 * Render-path counts from one start owner, capped at 2, and the owners at which the walk closed a
 * cycle. Both depend only on the start and the render graph, so one tree derivation walks each
 * route's start once for all of its component query uses.
 */
interface RenderWalkV1 {
  readonly counts: ReadonlyMap<string, number>;
  readonly cycleEntries: readonly string[];
}

function renderWalkV1(
  edgesByOwner: ReadonlyMap<string, readonly string[]>,
  start: string,
): RenderWalkV1 {
  const counts = new Map<string, number>();
  const cycleEntries: string[] = [];
  const visit = (key: string, path: ReadonlySet<string>): void => {
    counts.set(key, Math.min(2, (counts.get(key) ?? 0) + 1));
    const nextPath = new Set(path).add(key);
    for (const nextKey of edgesByOwner.get(key) ?? []) {
      if (nextPath.has(nextKey)) {
        cycleEntries.push(nextKey);
        continue;
      }
      visit(nextKey, nextPath);
    }
  };
  visit(start, new Set());
  return { counts, cycleEntries };
}

/** Where a component read renders: its owner routes, or why no single instance per leaf exists. */
type ComponentRenderPlacement =
  | Readonly<{ kind: "traced"; ownerRouteIds: readonly string[] }>
  | Readonly<{ kind: "untraced"; reason: "unresolved-render-owner" | "multiple-active-instances" }>;

const UNRESOLVED_RENDER_OWNER: ComponentRenderPlacement = Object.freeze({
  kind: "untraced",
  reason: "unresolved-render-owner",
});
const MULTIPLE_ACTIVE_INSTANCES: ComponentRenderPlacement = Object.freeze({
  kind: "untraced",
  reason: "multiple-active-instances",
});

/** The route entries' start owners and their render walks, derived once per tree derivation. */
interface RouteOwnerWalksV1 {
  starts?: readonly (readonly [RouteEntry, string])[];
  readonly walks: Map<string, RenderWalkV1>;
}

/**
 * The routes on which `use`'s component renders as exactly one instance per active leaf, or why it
 * does not: no render path from any route start reaches it (`unresolved-render-owner`), or one
 * leaf would hold two instances (`multiple-active-instances`).
 */
function componentOwnerRouteIds(
  context: TreeContext,
  edgesByOwner: ReadonlyMap<string, readonly string[]>,
  use: NativeQueryUseSite,
  routes: BuiltRoutes,
  generatedRootEntrySlot: SlotId | undefined,
  shared: RouteOwnerWalksV1,
): ComponentRenderPlacement {
  const ownerSlot = use.ownerSlot;
  const separator = ownerSlot.indexOf("#");
  if (separator <= 0 || separator === ownerSlot.length - 1) refuse("route-ownership", ownerSlot);
  const queryOwnerKey = namedOwner(context, ownerSlot, use);
  const reachesQueryOwner = (startKey: string): boolean => {
    const pending = [startKey];
    const seen = new Set<string>();
    while (pending.length > 0) {
      const key = pending.pop()!;
      if (key === queryOwnerKey) return true;
      if (seen.has(key)) continue;
      seen.add(key);
      for (const next of edgesByOwner.get(key) ?? []) pending.push(next);
    }
    return false;
  };
  // Paths from `start` that reach the query owner, capped at 2; a cycle that reaches it counts 2.
  const pathCount = (start: string): number => {
    let walk = shared.walks.get(start);
    if (walk === undefined) {
      walk = renderWalkV1(edgesByOwner, start);
      shared.walks.set(start, walk);
    }
    return walk.cycleEntries.some(reachesQueryOwner) ? 2 : (walk.counts.get(queryOwnerKey) ?? 0);
  };
  let routeStarts: readonly (readonly [RouteEntry, string])[];
  if (routes.entries.length === 0) {
    if (generatedRootEntrySlot === undefined) refuse("route-ownership", "generated-root-entry");
    routeStarts = [[routes.root, namedOwner(context, generatedRootEntrySlot, use)]];
  } else {
    routeStarts = shared.starts ??= routes.entries.flatMap((entry) => {
      if (entry.componentTarget === null) return [];
      const owner = context.ownerOf(entry.componentTarget);
      // A component naming no owner renders nothing the graph knows; it never reaches the query owner.
      return [
        [
          entry,
          owner === undefined
            ? `target\0${targetKey(entry.componentTarget)}`
            : ownerKey(owner.path, owner.owner.occurrence),
        ] as const,
      ];
    });
  }
  const matches: RouteEntry[] = [];
  for (const [entry, start] of routeStarts) {
    const count = pathCount(start);
    if (count > 1) return MULTIPLE_ACTIVE_INSTANCES;
    if (count === 1) matches.push(entry);
  }
  if (matches.length === 0) return UNRESOLVED_RENDER_OWNER;
  const occupiedLeaves = new Set<string>();
  for (const entry of matches) {
    for (const leaf of activeLeaves(routes, entry.routeId)) {
      if (occupiedLeaves.has(leaf)) return MULTIPLE_ACTIVE_INSTANCES;
      occupiedLeaves.add(leaf);
    }
  }
  return freeze({
    kind: "traced",
    ownerRouteIds: freezeList(matches.map((entry) => entry.routeId).sort(canonicalBytewiseCompare)),
  });
}

/** The route occurrences of a carrier's route owners, matched on the owners' keys. */
function carrierRouteEntries(
  carrier: NativeRoutePreloadQueryUseSite,
  routes: BuiltRoutes,
): readonly RouteEntry[] {
  if (carrier.routeOwners.length === 0) refuse("route-ownership", carrier.queryUseSiteId);
  const result: RouteEntry[] = [];
  const seen = new Set<string>();
  for (const owner of carrier.routeOwners) {
    const key = `${at(owner.modulePath, owner.call)}:${at(owner.route.path, owner.route.occurrence)}`;
    // A file page's owner names its `route` configuration object, with no route call.
    const entries = routes.entries.filter((entry) =>
      entry.file !== null
        ? entry.file.source.config !== null &&
          owner.call.length === 0 &&
          entry.file.source.config.path === owner.modulePath &&
          anchorKey(entry.file.source.config) === anchorKey(owner.route)
        : entry.route !== null &&
          entry.route.modulePath === owner.modulePath &&
          sameOccurrence(entry.route.row.call, owner.call) &&
          anchorKey(entry.route.row.at) === anchorKey(owner.route),
    );
    if (entries.length === 0) refuse("missing-route", key);
    for (const entry of entries) {
      const preload = entryPreload(entry);
      if (preload === null || preload.target === null) refuse("route-ownership", key);
      if (
        anchorKey(preload.site) !== anchorKey(owner.preloadSite) ||
        !sameTarget(preload.target, owner.preloadTarget) ||
        entry.routePath !== owner.routePath
      )
        refuse("route-ownership", key);
      if (seen.has(entry.routeId)) continue;
      seen.add(entry.routeId);
      result.push(entry);
    }
  }
  if (result.length === 0) refuse("route-ownership", carrier.queryUseSiteId);
  return Object.freeze(
    result.sort((left, right) => canonicalBytewiseCompare(left.routeId, right.routeId)),
  );
}

/** Each route's active leaves, from one walk of every leaf's chain; `buildRoutes` refused cycles. */
const ACTIVE_LEAVES = new WeakMap<BuiltRoutes, ReadonlyMap<string, readonly string[]>>();
const NO_LEAVES: readonly string[] = Object.freeze([]);

function activeLeaves(routes: BuiltRoutes, routeId: string): readonly string[] {
  let byRoute = ACTIVE_LEAVES.get(routes);
  if (byRoute === undefined) {
    const leaves =
      routes.entries.length === 0
        ? [routes.root]
        : routes.entries.filter((entry) => entry.children.length === 0);
    const lists = new Map<string, string[]>();
    for (const leaf of leaves) {
      for (
        let cursor: string | undefined = leaf.routeId;
        cursor !== undefined;
        cursor = routes.parentById.get(cursor)
      ) {
        const list = lists.get(cursor) ?? [];
        list.push(leaf.routeId);
        lists.set(cursor, list);
      }
    }
    byRoute = new Map(
      [...lists].map(([id, list]) => [id, Object.freeze(list.sort(canonicalBytewiseCompare))]),
    );
    ACTIVE_LEAVES.set(routes, byRoute);
  }
  return byRoute.get(routeId) ?? NO_LEAVES;
}

function inheritedRouteParameterNames(entry: RouteEntry, routes: BuiltRoutes): ReadonlySet<string> {
  const byId = new Map<string, RouteEntry>([
    [routes.root.routeId, routes.root],
    ...routes.entries.map((candidate) => [candidate.routeId, candidate] as const),
  ]);
  const names = new Set<string>();
  let cursor: RouteEntry | undefined = entry;
  const seen = new Set<string>();
  while (cursor !== undefined) {
    if (seen.has(cursor.routeId)) refuse("route-cycle", cursor.routeId);
    seen.add(cursor.routeId);
    for (const name of routeParameterNames(cursor.routePath)) names.add(name);
    const parentId: string | undefined = cursor.parentRouteId;
    cursor = parentId === undefined ? undefined : byId.get(parentId);
    if (parentId !== undefined && cursor === undefined) refuse("missing-route", parentId);
  }
  return names;
}

function rosterEntry(read: NativeQueryReadRecord): NativeQueryRosterEntry {
  return freeze({
    queryUseSiteId: read.queryUseSiteId,
    queryId: read.queryId,
    queryVersion: read.queryVersion,
    ownerRouteIds: freezeList(read.ownerRouteIds),
    arguments: freezeList(read.arguments.map((argument) => freeze({ ...argument }))),
    settlement: read.settlement,
  });
}

function rosterIdentity(value: NativeQueryRosterEntry): string {
  return JSON.stringify([
    value.queryUseSiteId,
    value.queryId,
    value.queryVersion,
    value.ownerRouteIds,
    value.arguments,
    value.settlement,
  ]);
}

function canonicalRoster(
  values: readonly NativeQueryRosterEntry[],
): readonly NativeQueryRosterEntry[] {
  return Object.freeze(
    [...values].sort((left, right) =>
      canonicalBytewiseCompare(left.queryUseSiteId, right.queryUseSiteId),
    ),
  );
}

function activeViewFor(
  reads: readonly NativeQueryReadRecord[],
  routes: BuiltRoutes,
): readonly NativeActiveViewRosterEntry[] {
  const rows: NativeActiveViewRosterEntry[] = [];
  for (const read of reads) {
    if (read.settlement === "ordinary-revalidation") continue;
    const leaves = new Set<string>();
    for (const routeId of read.ownerRouteIds) {
      for (const leafRouteId of activeLeaves(routes, routeId)) leaves.add(leafRouteId);
    }
    for (const leafRouteId of leaves) {
      rows.push(freeze({ leafRouteId, queryUseSiteId: read.queryUseSiteId }));
    }
  }
  return Object.freeze(
    rows.sort(
      (left, right) =>
        canonicalBytewiseCompare(left.leafRouteId, right.leafRouteId) ||
        canonicalBytewiseCompare(left.queryUseSiteId, right.queryUseSiteId),
    ),
  );
}

/** The preload function of a carrier's route owners (`carrierRouteEntries` proved they agree). */
function carrierPreloadTarget(carrier: NativeRoutePreloadQueryUseSite): NativeTargetV1 {
  const owner = carrier.routeOwners[0];
  if (owner === undefined) refuse("route-ownership", carrier.queryUseSiteId);
  return owner.preloadTarget;
}

/** The read owner of a route-preload call: the preload function's declaration (and path within it). */
function preloadReadOwnerId(target: NativeTargetV1): string {
  return target.kind === "decl" && target.within.length === 0
    ? `preload:${canonicalDeclKey(target.key)}`
    : `preload:${targetKey(target)}`;
}

function buildPreloadFunctions(
  context: TreeContext,
  carriers: readonly NativeRoutePreloadQueryUseSite[],
  routeOwnersByUse: ReadonlyMap<string, readonly RouteEntry[]>,
  routes: BuiltRoutes,
  queryRows: ReadonlyMap<string, NativeRouterQueryCensus["queries"][number]>,
): ReadonlyMap<string, NativeRouterPreloadFunction> {
  const functions = new Map<string, NativeRouterPreloadFunction>();
  for (const route of routes.entries) {
    const target = entryPreload(route)?.target;
    if (route.preloadSiteId === undefined || target === null || target === undefined) continue;
    functions.set(
      route.routeId,
      freeze({
        preloadSiteId: route.preloadSiteId,
        routeId: route.routeId,
        authoredTarget: target,
        generatedCalls: freezeList([]),
        composition: "authored-and-generated",
      }),
    );
  }
  for (const carrier of carriers) {
    const owners = routeOwnersByUse.get(carrier.queryUseSiteId);
    if (owners === undefined || owners.length === 0)
      refuse("route-ownership", carrier.queryUseSiteId);
    const query = queryRows.get(carrier.queryId);
    if (query === undefined) refuse("missing-query-use", carrier.queryUseSiteId);
    if (query.queryVersion !== carrier.queryVersion)
      refuse("version-mismatch", carrier.queryUseSiteId);
    const argumentsForCall = preloadArguments(
      context,
      carrier.sourceUse,
      carrierPreloadTarget(carrier),
      carrier,
      owners.map((owner) => inheritedRouteParameterNames(owner, routes)),
    );
    const call = freeze({
      queryUseSiteId: carrier.queryUseSiteId,
      queryId: carrier.queryId,
      queryVersion: carrier.queryVersion,
      sourceServerReferenceId: carrier.sourceServerReferenceId,
      arguments: argumentsForCall,
    });
    for (const owner of owners) {
      const preloadSiteId = owner.preloadSiteId;
      const target = entryPreload(owner)?.target;
      if (preloadSiteId === undefined || target === null || target === undefined) {
        refuse("route-ownership", owner.key);
      }
      const existing = functions.get(owner.routeId);
      const generatedCalls = [...(existing?.generatedCalls ?? []), call].sort((left, right) =>
        canonicalBytewiseCompare(left.queryUseSiteId, right.queryUseSiteId),
      );
      functions.set(
        owner.routeId,
        freeze({
          preloadSiteId,
          routeId: owner.routeId,
          authoredTarget: target,
          generatedCalls: freezeList(generatedCalls),
          composition: "authored-and-generated",
        }),
      );
    }
  }
  return functions;
}

/** The one route call's declaration owner, from the project's route rows and their projection. */
function exactRouteOwner(
  rows: readonly RouteRow[],
  projection: NativeRouteProjectionV1,
): Extract<NativeRouteRootOwnerV1, { readonly kind: "declaration" }> | undefined {
  const calls = new Map(rows.map((route) => [routeCallKey(route), route] as const));
  if (calls.size === 0) return undefined;
  if (calls.size !== 1) refuse("route-root", "multiple route calls");
  const { modulePath, row } = [...calls.values()][0]!;
  const owner = projection.owner;
  if (
    owner?.kind !== "declaration" ||
    owner.call.path !== modulePath ||
    !sameOccurrence(owner.call.occurrence, row.call)
  ) {
    refuse("route-ownership", at(modulePath, row.call));
  }
  return owner;
}

/**
 * Walk up from `occurrence` of module `path` to the declaration holding it: the nearest `const`
 * (and, with `functions`, function declaration) naming one identifier.
 */
function containerSlot(
  context: TreeContext,
  path: string,
  occurrence: readonly number[],
  functions: boolean,
): SlotId {
  const module = context.moduleAt(path, occurrence);
  for (let length = occurrence.length; length >= 1; length -= 1) {
    const node = nodeAtPath(module, occurrence.slice(0, length));
    if (node === undefined) break;
    if (VarDecl.is(node)) {
      const target = VarDecl.target(node);
      if (!Ident.is(target)) break;
      return `${path}#${Ident.name(target)}` as SlotId;
    }
    if (functions && FuncDecl.is(node)) return `${path}#${FuncDecl.name(node)}` as SlotId;
    // A module-level declaration NF lifted from an authored `const` or function declaration.
    if (
      length === 1 &&
      ((functions && (InlineServerCallableDecl.is(node) || ComponentDecl.is(node))) ||
        (ComponentDecl.is(node) && ComponentDecl.arrow(node)) ||
        RouterDeclaration.is(node) ||
        CoreActionDecl.is(node) ||
        CollectionDecl.is(node))
    ) {
      const names = declarationLocalNames(node as DeclNode);
      if (names.length === 1) return `${path}#${names[0]!}` as SlotId;
    }
  }
  refuse("route-ownership", at(path, occurrence));
}

/** The declaration holding a route object literal. */
function routeContainerSlot(context: TreeContext, route: NativeRouteAnchorV1): SlotId {
  return containerSlot(context, route.path, route.occurrence, false);
}

/** The declaration holding a preload function. */
function declarationContainerSlot(context: TreeContext, target: NativeTargetV1): SlotId {
  const path = targetPath(target);
  const occurrence = targetOccurrence(context, target);
  if (path === undefined || occurrence === undefined) refuse("route-ownership", targetKey(target));
  return containerSlot(context, path, occurrence, true);
}

/** The local name a route's `component` value spells: an identifier or a member name. */
function componentLocalName(context: TreeContext, route: NativeRouteAnchorV1): string | null {
  const module = context.moduleAt(route.path, route.occurrence);
  const object = routeObject(context, route);
  let name: string | null = null;
  ObjectLit.properties(object).forEach((property, index) => {
    if (!Prop.is(property) || Prop.key(property) !== "component") return;
    const value = nodeAtPath(
      module,
      peelOccurrenceV1(module, [...route.occurrence, index, Prop.slots.value]),
    );
    name =
      value !== undefined && Ident.is(value)
        ? Ident.name(value)
        : value !== undefined && Member.is(value)
          ? Member.name(value)
          : null;
  });
  return name;
}

/** The page component slot of a file route; refused when its default export names no component declaration. */
function fileRouteComponentSlot(context: TreeContext, entry: RouteEntry): SlotId {
  const slot =
    entry.componentTarget === null ? undefined : componentSlot(context, entry.componentTarget);
  if (slot === undefined || slot === null) refuse("route-ownership", entry.file!.source.file);
  return slot;
}

/** File pages: one component row per page, held by the generated manifest in the Router owner. */
function fileComponentEmissionPlans(
  context: TreeContext,
  routes: BuiltRoutes,
  owner: Extract<NativeRouteRootOwnerV1, { readonly kind: "file-routes" }>,
): readonly NativeRouterComponentEmissionPlan[] {
  return freezeList(
    routes.entries.map((entry) =>
      freeze({
        localName: null,
        containerSlot: owner.routerSlot,
        slot: fileRouteComponentSlot(context, entry),
      }),
    ),
  );
}

/** The generated manifest's pages: the bound structure and, per page, its component and configuration. */
function fileRouteEmissionPlans(
  context: TreeContext,
  routes: BuiltRoutes,
  routing: NativeRouteRoutingInputV1,
): NativeRouterFilePagesEmissionPlan {
  if (routing.inventory === undefined || routing.projectScope === undefined)
    refuse("malformed-tree", "file-routes");
  const structure = retainedFileRoutePagesV1(routing.inventory, routing.projectScope);
  const byId = new Map(routes.entries.map((entry) => [entry.routeId, entry] as const));
  const pages = structure.routes.slice(1).map((row) => {
    const entry = byId.get(row.routeId);
    if (entry === undefined || entry.file?.source.file !== row.file)
      refuse("malformed-tree", row.file);
    return freeze({
      routeId: row.routeId,
      component: fileRouteComponentSlot(context, entry),
      config: entry.sourceSlot,
    });
  });
  if (
    pages.length !== routes.entries.length ||
    structure.routes[0]?.routeId !== routes.root.routeId
  ) {
    refuse("malformed-tree", "file-routes");
  }
  return freeze({ structure, pages: freezeList(pages) });
}

function componentEmissionPlans(
  context: TreeContext,
  rows: readonly RouteRow[],
): readonly NativeRouterComponentEmissionPlan[] {
  const plans: NativeRouterComponentEmissionPlan[] = [];
  const seenRoutes = new Set<string>();
  for (const { row } of rows) {
    if (row.component === null) continue;
    const routeKey = anchorKey(row.at);
    if (seenRoutes.has(routeKey)) continue;
    seenRoutes.add(routeKey);
    const slot = componentSlot(context, row.component);
    if (slot === null) continue;
    if (slot === undefined) refuse("route-ownership", targetKey(row.component));
    plans.push(
      freeze({
        localName: componentLocalName(context, row.at),
        containerSlot: routeContainerSlot(context, row.at),
        slot,
      }),
    );
  }
  return freezeList(plans);
}

/**
 * Query-reference emission rows: a pure projection of the census queries
 * joined to their query-transport server references and operation contracts.
 * The Router tree carries every census row; a route-less owner compiles from
 * the rows of its own declarations.
 */
export function queryReferenceEmissionPlans(
  input: Readonly<{
    queryCensus: Readonly<{ queries: readonly NativeRouterQueryCensus["queries"][number][] }>;
    serverReferences: DeriveNativeRouterTreeInput["serverReferences"];
    serverOperations: DeriveNativeRouterTreeInput["serverOperations"];
  }>,
): readonly NativeRouterQueryReferenceEmissionPlan[] {
  return freezeList(
    input.queryCensus.queries
      .map((query) => {
        const reference = input.serverReferences.find(
          (row) =>
            row.serverReferenceId === query.sourceServerReferenceId && row.transport === "query",
        );
        const operation =
          reference === undefined
            ? undefined
            : input.serverOperations.find(
                (row) =>
                  row.callableId === reference.callableId &&
                  row.operationVersion === reference.callableVersion,
              );
        if (reference === undefined || operation === undefined) {
          refuse("missing-query-use", query.sourceServerReferenceId);
        }
        return freeze({
          querySiteId: query.declarationId,
          queryId: query.queryId,
          queryVersion: query.queryVersion,
          sourceServerReferenceId: query.sourceServerReferenceId,
          modulePath: query.modulePath,
          exportName: query.exportName,
          ...(query.declarationOccurrencePath === undefined
            ? {}
            : { declarationOccurrencePath: query.declarationOccurrencePath }),
          routerKey: query.routerKey,
          contract: freeze({
            arguments: operation.contract.args,
            result: operation.contract.result,
          }),
        });
      })
      .sort((left, right) => canonicalBytewiseCompare(left.queryId, right.queryId)),
  );
}

function preloadCallEmissionPlans(
  input: DeriveNativeRouterTreeInput,
  reads: readonly NativeQueryReadRecord[],
  routeOwnersByUse: ReadonlyMap<string, readonly RouteEntry[]>,
): readonly NativeRouterPreloadCallEmissionPlan[] {
  return freezeList(
    input.routePreloadQueries
      .map((carrier) => {
        const query = input.queryCensus.queries.find((row) => row.queryId === carrier.queryId);
        const read = reads.find((row) => row.queryUseSiteId === carrier.queryUseSiteId);
        if (query === undefined || read?.settlement !== "route-preload") {
          refuse("missing-query-use", carrier.queryUseSiteId);
        }
        if (carrier.sourceUse.role !== "call") refuse("missing-query-use", carrier.queryUseSiteId);
        const owners = new Set<SlotId>();
        for (const owner of routeOwnersByUse.get(carrier.queryUseSiteId) ?? []) {
          if (owner.preloadOwnerSlot === null) refuse("route-ownership", carrier.queryUseSiteId);
          owners.add(owner.preloadOwnerSlot);
        }
        if (owners.size !== 1) refuse("route-ownership", carrier.queryUseSiteId);
        return freeze({
          queryUseSiteId: carrier.queryUseSiteId,
          queryId: carrier.queryId,
          queryVersion: carrier.queryVersion,
          queryModulePath: query.modulePath,
          queryExportName: query.exportName,
          ownerSlot: [...owners][0]!,
          sourceUse: freeze({ ...carrier.sourceUse, role: "call" as const }),
          arguments: freezeList(read.arguments.map((argument) => freeze({ ...argument }))),
        });
      })
      .sort((left, right) => canonicalBytewiseCompare(left.queryUseSiteId, right.queryUseSiteId)),
  );
}

function authoredPreloadOwnerSlots(
  context: TreeContext,
  rows: readonly RouteRow[],
): readonly SlotId[] {
  const slots = new Set<SlotId>();
  for (const { row } of rows) {
    if (row.preload === null || row.preload.target === null) continue;
    slots.add(declarationContainerSlot(context, row.preload.target));
  }
  return freezeList([...slots].sort(canonicalBytewiseCompare));
}

function authoredRouteSourceSlots(
  routes: BuiltRoutes,
  routeOwnerSlot: SlotId | undefined,
): readonly SlotId[] {
  const slots = new Set<SlotId>();
  if (routeOwnerSlot !== undefined) slots.add(routeOwnerSlot);
  for (const route of routes.entries) {
    if (route.sourceSlot !== null) slots.add(route.sourceSlot);
  }
  return freezeList([...slots].sort(canonicalBytewiseCompare));
}

interface NormalizedDeclarationLocation {
  readonly owner: DeclKey;
  readonly node: DeclNode;
  readonly occurrencePath: readonly number[];
}

function declarationKeyForSlot(slot: SlotId): DeclKey {
  const separator = slot.lastIndexOf("#");
  if (separator <= 0 || separator === slot.length - 1) {
    refuse("construction-closure", slot);
  }
  return freeze({ modulePath: slot.slice(0, separator), localName: slot.slice(separator + 1) });
}

function declarationSlot(key: DeclKey): SlotId {
  return `${key.modulePath}#${key.localName}` as SlotId;
}

function declarationInitializer(declIndex: DeclIndex, key: DeclKey): NormalizedDeclarationLocation {
  const declaration = declIndex.decls.get(key)?.declaration;
  // A declaration without an initializer refuses here, as it refused one step later before.
  const initializer =
    declaration !== undefined && VarDecl.is(declaration) ? VarDecl.init(declaration) : undefined;
  if (initializer === undefined) {
    refuse("construction-closure", declarationSlot(key));
  }
  return freeze({
    owner: key,
    node: initializer,
    occurrencePath: freezeList([VarDecl.slots.init]),
  });
}

/** A project's files by path, built once per construction closure. */
type ClosureFiles = ReadonlyMap<string, NormProject["files"][number]>;

function closureFilesV1(project: NormProject): ClosureFiles {
  const files = new Map<string, NormProject["files"][number]>();
  // The first file of a path is the one a search of `project.files` finds.
  for (const file of project.files) if (!files.has(file.path)) files.set(file.path, file);
  return files;
}

function projectNamespaceTarget(
  files: ClosureFiles,
  declIndex: DeclIndex,
  owner: DeclKey,
  reference: DeclarationReference,
): DeclKey | undefined {
  if (reference.path.length === 0) return undefined;
  const binding = files
    .get(owner.modulePath)
    ?.imports.find((candidate) => candidate.local === reference.name && candidate.imported === "*");
  if (binding === undefined) return undefined;
  const targetPath = resolveSpecifier(owner.modulePath, binding.specifier, files);
  if (targetPath === null) return undefined;
  const target = freeze({ modulePath: targetPath, localName: reference.path[0]! });
  return declIndex.decls.has(target) ? target : undefined;
}

/**
 * The declaration a lazy row's component value at `location` loads: what the shared resolver
 * `lazyRouteRowV1` reads there (inline, or through a module `const`), resolved to the target's
 * slot by `lazyRouteTargetSlotV1`, as the row facts resolve it. Undefined for a value that is no
 * read lazy row. `files` and `resolution` are built once per closure.
 */
function lazyRouteTarget(
  files: ClosureFiles,
  resolution: Readonly<{ project: ResolutionProjectV1; cache: ResolutionCacheV1 }>,
  declIndex: DeclIndex,
  location: NormalizedDeclarationLocation,
): DeclKey | undefined {
  const file = files.get(location.owner.modulePath);
  const declaration = declIndex.decls.get(location.owner)?.declaration;
  if (file === undefined || declaration === undefined || !Module.is(file.nf)) return undefined;
  const statement = Module.statements(file.nf).indexOf(declaration as never);
  if (statement < 0) return undefined;
  const lazy = lazyRouteRowV1(file.nf as DeclNode, () => file.imports, [
    statement,
    ...location.occurrencePath,
  ]);
  if (lazy?.kind !== "read") return undefined;
  const slot = lazyRouteTargetSlotV1(
    resolution.project,
    location.owner.modulePath,
    lazy,
    resolution.cache,
  );
  return slot === undefined ? undefined : declarationKeyForSlot(slot as SlotId);
}

function exactDeclarationReference(
  files: ClosureFiles,
  declIndex: DeclIndex,
  location: NormalizedDeclarationLocation,
): DeclKey | undefined {
  const references = declarationReferences(location.node);
  if (
    references.length !== 1 ||
    references[0]!.occurrencePath.length !== 0 ||
    (references[0]!.kind !== "name" && references[0]!.kind !== "member")
  )
    return undefined;
  const reference = references[0]!;
  const resolution = resolveBinding(
    { modulePath: location.owner.modulePath, declIndex },
    reference.name,
  );
  if (resolution.status === "bound" && isDeclTarget(resolution.target)) return resolution.target;
  return projectNamespaceTarget(files, declIndex, location.owner, reference);
}

/** `node`, the child of `location` at raw child index `index` (a slot or a walker index). */
function locationChild(
  location: NormalizedDeclarationLocation,
  node: DeclNode,
  index: number,
): NormalizedDeclarationLocation {
  return freeze({
    owner: location.owner,
    node,
    occurrencePath: freezeList([...location.occurrencePath, index]),
  });
}

function normalizedLocationKey(location: NormalizedDeclarationLocation): string {
  return `${canonicalDeclKey(location.owner)}\0${location.occurrencePath.join(".")}`;
}

function referenceOccurrenceKey(owner: DeclKey, occurrencePath: readonly number[]): string {
  return `${canonicalDeclKey(owner)}\0${occurrencePath.join(".")}`;
}

function referenceIsWithin(reference: readonly number[], prefix: readonly number[]): boolean {
  return (
    prefix.length <= reference.length &&
    prefix.every((index, position) => reference[position] === index)
  );
}

function normalizedOccurrenceIndices(value: string): readonly number[] | undefined {
  if (!/^root(?:\.(?:0|[1-9]\d*))*$/u.test(value)) return undefined;
  return value === "root" ? freezeList([]) : freezeList(value.slice(5).split(".").map(Number));
}

/**
 * Exact declaration inputs whose current values were captured while the
 * authored Router tree was constructed. Component value occurrences are live
 * because the emitter replaces those exact expressions with slot proxies;
 * another occurrence of the same declaration remains a construction edge.
 */
export function deriveNativeRouterConstructionClosure(
  project: NormProject,
  projection: NativeRouterTreeProjection,
  /** `project`'s declaration index, when the caller assembles it from retained module parts. */
  projectDeclIndex?: DeclIndex,
  /**
   * Receives every module whose NF the closure reads: a declaration node, a module's statements or
   * a resolution walk. Beside these it reads only `projection`'s emission and declaration-index
   * rows (keys, kinds, imports, exports); binding resolution's capture and tier fields, which read
   * a target's node, never reach its result.
   */
  reads?: Set<string>,
): readonly SlotId[] {
  const read = (path: string): void => void reads?.add(path);
  const owner = projection.emission.owner;
  const routeOwnerSlot = nativeRouteDeclarationSlotV1(owner);
  if (routeOwnerSlot === undefined && owner.kind !== "file-routes") return freezeList([]);
  const declIndex =
    projectDeclIndex ??
    buildDeclIndex(
      project.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports.map((binding) => ({
          local: binding.local,
          imported: binding.imported,
          specifier: binding.specifier,
        })),
      })),
    );
  if (owner.kind === "file-routes") {
    // The authored Router declaration and each page's `route` configuration, which `fileRoutes`
    // spreads into its route; page components are referenced only through the manifest's slots.
    const roots = [
      ...new Set([
        owner.routerSlot,
        ...(projection.emission.filePages?.pages ?? []).flatMap((page) =>
          page.config === null ? [] : [page.config],
        ),
      ]),
    ].map(declarationKeyForSlot);
    return constructionClosureOf(
      closureFilesV1(project),
      projection,
      declIndex,
      roots,
      () => undefined,
      read,
    );
  }
  if (routeOwnerSlot === undefined) return freezeList([]);
  const routeOwner = declarationKeyForSlot(routeOwnerSlot);
  read(routeOwner.modulePath);
  const rootInitializer = declarationInitializer(declIndex, routeOwner);
  const rootCall = rootInitializer.node;
  // CollectionDecl cannot reach here (routeOwnerSlot names the Router construction declaration).
  if (!Call.is(rootCall) || Call.argCount(rootCall) === 0) {
    refuse("construction-closure", routeOwnerSlot);
  }
  const rootArgument = locationChild(
    rootInitializer,
    Call.arg(rootCall, 0),
    Call.argSlot(rootCall, 0),
  );
  // A `createRouter` table's routes are its options' `routes` value; the other options are
  // ordinary construction inputs.
  const rootRoutes = (() => {
    const options = rootArgument.node;
    if (!ObjectLit.is(options)) refuse("construction-closure", routeOwnerSlot);
    const index = ObjectLit.properties(options).findIndex(
      (property) => Prop.is(property) && Prop.key(property) === "routes",
    );
    const property = index === -1 ? undefined : ObjectLit.property(options, index);
    if (property === undefined || !Prop.is(property))
      refuse("construction-closure", routeOwnerSlot);
    return locationChild(
      locationChild(rootArgument, property, index),
      Prop.value(property),
      Prop.slots.value,
    );
  })();
  const files = closureFilesV1(project);
  /** The argument of a `defineRoute(...)` / `defineRoutes(...)` call, which returns it. */
  const factoryArgument = (
    location: NormalizedDeclarationLocation,
  ): NormalizedDeclarationLocation | undefined => {
    const node = location.node;
    if (!Call.is(node) || Call.argCount(node) !== 1) return undefined;
    const callee = Call.callee(node);
    if (!Ident.is(callee)) return undefined;
    const factory = files
      .get(location.owner.modulePath)
      ?.imports.some(
        (binding) =>
          binding.local === Ident.name(callee) &&
          binding.specifier === "@solidjs/router" &&
          (binding.imported === "defineRoute" || binding.imported === "defineRoutes"),
      );
    return factory === true
      ? locationChild(location, Call.arg(node, 0), Call.argSlot(node, 0))
      : undefined;
  };

  const resolution = {
    project: {
      moduleAt: (path: string) => {
        read(path);
        return files.get(path)?.nf as DeclNode | undefined;
      },
    },
    cache: resolutionCacheV1(),
  };
  const livePrefixes = new Map<string, readonly number[]>();
  const seenRouteObjects = new Set<string>();
  const usedComponents = new Set<number>();
  // The emitted components by container and slot, in emission order: a route object takes the
  // first one no earlier object took.
  const componentsBySlot = new Map<string, number[]>();
  projection.emission.components.forEach((component, index) => {
    const key = `${component.containerSlot}\0${component.slot}`;
    const indices = componentsBySlot.get(key);
    if (indices === undefined) componentsBySlot.set(key, [index]);
    else indices.push(index);
  });

  const resolveRouteExpression = (
    location: NormalizedDeclarationLocation,
    ancestors: ReadonlySet<string>,
  ): {
    readonly location: NormalizedDeclarationLocation;
    readonly ancestors: ReadonlySet<string>;
  } => {
    if (location.node.kind === "ArrayLit" || location.node.kind === "ObjectLit") {
      return { location, ancestors };
    }
    const argument = factoryArgument(location);
    if (argument !== undefined) return resolveRouteExpression(argument, ancestors);
    const target = exactDeclarationReference(files, declIndex, location);
    if (target === undefined) refuse("construction-closure", normalizedLocationKey(location));
    const targetKey = canonicalDeclKey(target);
    if (ancestors.has(targetKey)) refuse("construction-closure", declarationSlot(target));
    read(target.modulePath);
    return resolveRouteExpression(
      declarationInitializer(declIndex, target),
      new Set([...ancestors, targetKey]),
    );
  };

  const visitRouteObjects = (
    location: NormalizedDeclarationLocation,
    ancestors: ReadonlySet<string>,
  ): void => {
    const resolved = resolveRouteExpression(location, ancestors);
    if (resolved.location.node.kind === "ArrayLit") {
      forEachRuntimeChild(resolved.location.node, (element, index) => {
        visitRouteObject(locationChild(resolved.location, element, index), resolved.ancestors);
      });
      return;
    }
    visitRouteObject(resolved.location, resolved.ancestors);
  };

  const visitRouteObject = (
    location: NormalizedDeclarationLocation,
    ancestors: ReadonlySet<string>,
  ): void => {
    const resolved = resolveRouteExpression(location, ancestors);
    if (resolved.location.node.kind !== "ObjectLit") {
      refuse("construction-closure", normalizedLocationKey(resolved.location));
    }
    const routeObjectKey = normalizedLocationKey(resolved.location);
    if (seenRouteObjects.has(routeObjectKey)) return;
    seenRouteObjects.add(routeObjectKey);
    const objectNode = resolved.location.node;
    for (let index = 0; index < childCount(objectNode); index += 1) {
      if (!isRuntimeChild(objectNode, index)) continue;
      const property = childAt(objectNode, index);
      // A method (`component() {}`) carries its FunctionExpr where a property carries its value.
      let name: string;
      let valueNode: DeclNode;
      let valueSlot: number;
      if (Prop.is(property)) {
        name = Prop.key(property);
        valueNode = Prop.value(property);
        valueSlot = Prop.slots.value;
      } else if (MethodProp.is(property)) {
        name = MethodProp.key(property);
        valueNode = MethodProp.method(property);
        valueSlot = MethodProp.slots.method;
      } else continue;
      const value = locationChild(
        locationChild(resolved.location, property, index),
        valueNode,
        valueSlot,
      );
      if (name === "children") {
        visitRouteObjects(value, resolved.ancestors);
        continue;
      }
      if (name !== "component") continue;
      if (value.node.kind === "Arrow" || value.node.kind === "FunctionExpr") {
        livePrefixes.set(
          referenceOccurrenceKey(value.owner, value.occurrencePath),
          value.occurrencePath,
        );
        continue;
      }
      // A lazy row names its page by `lazy(() => import("./page"))`, inline or through a `const`
      // of the table's module; the emitter replaces the value with the page's slot.
      const reference = exactDeclarationReference(files, declIndex, value);
      read(value.owner.modulePath);
      const target = lazyRouteTarget(files, resolution, declIndex, value) ?? reference;
      const targetKind = target === undefined ? undefined : declIndex.decls.get(target)?.declKind;
      // A component may be a function declared either way.
      const targetRecord = target === undefined ? undefined : declIndex.decls.get(target);
      if (target !== undefined && targetKind !== "ComponentDecl") read(target.modulePath);
      if (
        target === undefined ||
        (targetKind !== "ComponentDecl" &&
          (targetRecord === undefined || declaredFunction(targetRecord.declaration) === undefined))
      ) {
        refuse("construction-closure", normalizedLocationKey(value));
      }
      const targetSlot = declarationSlot(target);
      const containerSlot = declarationSlot(resolved.location.owner);
      const componentIndex = componentsBySlot
        .get(`${containerSlot}\0${targetSlot}`)
        ?.find((candidateIndex) => !usedComponents.has(candidateIndex));
      if (componentIndex === undefined) refuse("construction-closure", targetSlot);
      usedComponents.add(componentIndex);
      // An inline `lazy(...)` names only `solid-js`'s `lazy`, no project declaration.
      if (reference === undefined) continue;
      livePrefixes.set(
        referenceOccurrenceKey(value.owner, value.occurrencePath),
        value.occurrencePath,
      );
    }
  };

  visitRouteObjects(rootRoutes, new Set([canonicalDeclKey(routeOwner)]));
  if (usedComponents.size !== projection.emission.components.length) {
    refuse("construction-closure", "component-roster");
  }
  const livePrefixFor = (
    owner: DeclKey,
    occurrencePath: readonly number[],
  ): readonly number[] | undefined => {
    for (let length = occurrencePath.length; length >= 0; length -= 1) {
      const prefix = occurrencePath.slice(0, length);
      const found = livePrefixes.get(referenceOccurrenceKey(owner, prefix));
      if (found !== undefined && referenceIsWithin(occurrencePath, found)) return found;
    }
    return undefined;
  };
  return constructionClosureOf(files, projection, declIndex, [routeOwner], livePrefixFor, read);
}

/**
 * The construction closure from `roots`: every declaration their values reach, except live
 * component occurrences (`livePrefixFor`) and the deferred query reads of generated preload calls.
 */
function constructionClosureOf(
  files: ClosureFiles,
  projection: NativeRouterTreeProjection,
  declIndex: DeclIndex,
  roots: readonly DeclKey[],
  livePrefixFor: (
    owner: DeclKey,
    occurrencePath: readonly number[],
  ) => readonly number[] | undefined,
  /** Receives each module whose NF this reads (`deriveNativeRouterConstructionClosure`'s `reads`). */
  read: (path: string) => void,
): readonly SlotId[] {
  const deferredQueryCalls = new Set<string>();
  for (const call of projection.emission.preloadCalls) {
    const owner = declarationKeyForSlot(call.ownerSlot);
    read(owner.modulePath);
    const indices = normalizedOccurrenceIndices(call.sourceUse.occurrencePath);
    const module = files.get(owner.modulePath)?.nf;
    const declaration = declIndex.decls.get(owner)?.declaration;
    const declarationIndex =
      module === undefined || !Module.is(module) || declaration === undefined
        ? -1
        : Module.statements(module).indexOf(declaration as never);
    if (indices === undefined || indices[0] !== declarationIndex) {
      refuse("construction-closure", call.queryUseSiteId);
    }
    deferredQueryCalls.add(referenceOccurrenceKey(owner, [...indices.slice(1), 0]));
  }

  const closure = planDeclarationClosure([...roots], declIndex, {
    resolveTarget: (owner, reference) => projectNamespaceTarget(files, declIndex, owner, reference),
    classify: ({ owner, reference, resolution, target, targetRecord }) => {
      if (livePrefixFor(owner, reference.occurrencePath) !== undefined) return "live";
      if (target !== undefined && targetRecord !== undefined) {
        if (
          deferredQueryCalls.has(referenceOccurrenceKey(owner, reference.occurrencePath)) &&
          (targetRecord.declKind === "RouterClientQueryDecl" ||
            targetRecord.declKind === "RouterServerQueryDecl")
        )
          return "deferred";
        return "construction";
      }
      if (resolution.status === "bound" && resolution.origin === "language") return "ignore";
      const imported = files
        .get(owner.modulePath)
        ?.imports.find((binding) => binding.local === reference.name);
      return imported !== undefined && isProjectSpecifier(imported.specifier) ? "refuse" : "ignore";
    },
  });
  const refusal = closure.refusals[0];
  if (refusal !== undefined) {
    refuse(
      "construction-closure",
      `${declarationSlot(refusal.owner)}:${refusal.reference.occurrencePath.join(".")}`,
    );
  }
  // The walk read each construction declaration's node.
  for (const key of closure.construction) read(key.modulePath);
  return freezeList(closure.construction.map(declarationSlot).sort(canonicalBytewiseCompare));
}

/**
 * Build the route/read/roster sidecar from query census and route-preload carrier rows.
 *
 * The only query-use inputs are `queryCensus.uses` and the exact route-preload carrier
 * list. In particular, this function never scans source call edges to discover
 * another query use. Route-preload arguments are reconstructed only from the
 * carrier's NF call and the route's declared parameter contract; unsupported
 * expressions refuse with KST_DATA_OPERATION_ARTIFACT_INVALID.
 */
export function deriveNativeRouterTree(
  input: DeriveNativeRouterTreeInput,
): NativeRouterTreeProjection {
  return deriveNativeRouterTreeInV1(treeContext(input.project, input.view, input.frame), input);
}

/** The tree of `input` over `context`, which serves every module read the derivation makes. */
function deriveNativeRouterTreeInV1(
  context: TreeContext,
  input: DeriveNativeRouterTreeInput,
): NativeRouterTreeProjection {
  const routeSource = input.routes;
  const rows = routeRows(input.routing, routeSource);
  const filePages = nativeRouteFilePagesV1(input.routing);
  const routes = filePages
    ? buildFileRoutes(context, input.routing, routeSource)
    : buildRoutes(context, rows);
  const queryRows = queryById(input.queryCensus);
  const routeOwnersByUse = new Map<string, readonly RouteEntry[]>();
  for (const carrier of input.routePreloadQueries) {
    if (routeOwnersByUse.has(carrier.queryUseSiteId))
      refuse("duplicate-read", carrier.queryUseSiteId);
    const ownerEntries = carrierRouteEntries(carrier, routes);
    // One lexical preload call shared by multiple route occurrences has no
    // single route identity or parameter environment. Collapsing those owners
    // to an ancestor would activate unrelated leaves and could invent
    // arguments. Refuse until the census can name occurrence-specific calls.
    if (ownerEntries.length !== 1) refuse("route-ownership", carrier.queryUseSiteId);
    routeOwnersByUse.set(carrier.queryUseSiteId, ownerEntries);
  }
  const preloadFunctions = buildPreloadFunctions(
    context,
    input.routePreloadQueries,
    routeOwnersByUse,
    routes,
    queryRows,
  );
  const parentById = routes.parentById;
  const reads: NativeQueryReadRecord[] = [];
  const classifications: NativeRouterReadClassification[] = [];
  const readSites = new Set<string>();
  const readPositions = new Set<string>();
  const seenComponentUses = new Set<string>();
  const addRead = (
    read: NativeQueryReadRecord,
    classification: NativeRouterReadKind,
    ownerRouteIds: readonly string[],
  ): void => {
    if (readSites.has(read.queryUseSiteId)) refuse("duplicate-read", read.queryUseSiteId);
    const position = `${read.ownerId}\0${read.occurrence}`;
    if (readPositions.has(position)) refuse("duplicate-read", read.occurrence);
    const query = queryRows.get(read.queryId);
    if (query === undefined) refuse("missing-query-use", read.queryUseSiteId);
    if (query.queryVersion !== read.queryVersion) refuse("version-mismatch", read.queryUseSiteId);
    // Only an ordinary-revalidation read has no owner route: it belongs to no active view.
    if (read.settlement === "ordinary-revalidation") {
      if (read.ownerRouteIds.length !== 0) refuse("route-ownership", read.queryUseSiteId);
    } else if (read.ownerRouteIds.length === 0) refuse("missing-route", read.queryUseSiteId);
    for (const routeId of read.ownerRouteIds) {
      if (!parentById.has(routeId)) refuse("missing-route", routeId);
    }
    if (read.settlement === "route-preload" && read.ownerRouteIds.length !== 1) {
      refuse("route-ownership", read.queryUseSiteId);
    }
    if (read.settlement !== "route-preload" && read.arguments.length !== 0) {
      refuse("settlement-arguments", read.queryUseSiteId);
    }
    readSites.add(read.queryUseSiteId);
    readPositions.add(position);
    reads.push(
      freeze({
        ...read,
        arguments: freezeList(read.arguments.map((argument) => freeze({ ...argument }))),
      }),
    );
    classifications.push(
      freeze({
        classification,
        read,
        ownerRouteIds: freezeList(ownerRouteIds),
        activeLeafRouteIds: freezeList(
          [...new Set(ownerRouteIds.flatMap((routeId) => activeLeaves(routes, routeId)))].sort(
            canonicalBytewiseCompare,
          ),
        ),
      }),
    );
  };

  let edgesByOwner: ReadonlyMap<string, readonly string[]> | undefined;
  const routeOwnerWalks: RouteOwnerWalksV1 = { walks: new Map() };
  // A mapping names its query by declaration and source reference (`resolveQuery`).
  const optimisticQueries = new Set(
    input.optimisticMappings.map(
      (mapping) => `${mapping.querySiteId}\0${mapping.queryServerReferenceId}`,
    ),
  );
  for (const use of input.queryCensus.uses) {
    if (seenComponentUses.has(use.queryUseSiteId)) refuse("duplicate-read", use.queryUseSiteId);
    seenComponentUses.add(use.queryUseSiteId);
    const query = queryRows.get(use.queryId);
    if (query === undefined) refuse("missing-query-use", use.queryUseSiteId);
    if (query.queryVersion !== use.queryVersion) refuse("version-mismatch", use.queryUseSiteId);
    const placement = componentOwnerRouteIds(
      context,
      (edgesByOwner ??= renderGraph(context)),
      use,
      routes,
      input.generatedRootEntrySlot,
      routeOwnerWalks,
    );
    // A read the census cannot place on one instance per leaf stays outside every active view
    // (`docs/specs/data.md#queries`). An optimistic mapping needs the read in the active view its action settles, so
    // a read of a mapped query still refuses.
    if (
      placement.kind === "untraced" &&
      optimisticQueries.has(`${query.declarationId}\0${query.sourceServerReferenceId}`)
    )
      refuseRenderOwner(placement.reason, use);
    const ownerRouteIds =
      placement.kind === "traced" ? placement.ownerRouteIds : freezeList<string>([]);
    const settlement =
      placement.kind === "traced" ? ("active-key" as const) : ("ordinary-revalidation" as const);
    addRead(
      freeze({
        queryUseSiteId: use.queryUseSiteId,
        ownerId: use.ownerSlot,
        occurrence: use.sourceUse.occurrencePath,
        queryId: use.queryId,
        queryVersion: use.queryVersion,
        ownerRouteIds,
        arguments: freezeList([]),
        settlement,
      }),
      settlement,
      ownerRouteIds,
    );
  }

  for (const carrier of input.routePreloadQueries) {
    const ownerEntries = routeOwnersByUse.get(carrier.queryUseSiteId);
    if (ownerEntries === undefined) refuse("missing-query-use", carrier.queryUseSiteId);
    const query = queryRows.get(carrier.queryId);
    if (query === undefined) refuse("missing-query-use", carrier.queryUseSiteId);
    if (query.queryVersion !== carrier.queryVersion)
      refuse("version-mismatch", carrier.queryUseSiteId);
    const ownerRouteIds = ownerEntries.map((entry) => entry.routeId);
    const preloadTarget = carrierPreloadTarget(carrier);
    const argumentsForCall = preloadArguments(
      context,
      carrier.sourceUse,
      preloadTarget,
      carrier,
      ownerEntries.map((owner) => inheritedRouteParameterNames(owner, routes)),
    );
    addRead(
      freeze({
        queryUseSiteId: carrier.queryUseSiteId,
        ownerId: preloadReadOwnerId(preloadTarget),
        occurrence: carrier.sourceUse.occurrencePath,
        queryId: carrier.queryId,
        queryVersion: carrier.queryVersion,
        ownerRouteIds: freezeList(ownerRouteIds),
        arguments: argumentsForCall,
        settlement: "route-preload",
      }),
      "route-preload",
      ownerRouteIds,
    );
  }

  if (seenComponentUses.size !== input.queryCensus.uses.length) {
    refuse("missing-query-use", "query-census");
  }
  const routeRecords = [
    routeRecord(routes.root),
    ...routes.entries.filter((entry) => entry !== routes.root).map(routeRecord),
  ].sort((left, right) => canonicalBytewiseCompare(left.routeId, right.routeId));
  const tree = routeNode(
    routes.root,
    preloadFunctions,
    routeObjectResolver(context, routes, input.generatedRootEntrySlot),
  );
  const treeRoutes = flattenTree(tree);
  const serverRoster = canonicalRoster(reads.map(rosterEntry));
  const clientRoster = canonicalRoster(reads.map(rosterEntry));
  const routePreloadRoster = canonicalRoster(
    serverRoster.filter((row) => row.settlement === "route-preload"),
  );
  const serverPreloadRoster = canonicalRoster(serverRoster);
  const clientQueryRoster = canonicalRoster(clientRoster);
  const routeOwner = exactRouteOwner(rows, routeSource);
  const fileOwner =
    filePages && routeSource.owner?.kind === "file-routes" ? routeSource.owner : undefined;
  const owner: NativeRouteRootOwnerV1 =
    fileOwner ??
    (routes.entries.length === 0
      ? input.generatedRootEntrySlot === undefined
        ? refuse("route-ownership", "generated-root-entry")
        : nativeGeneratedRootOwnerV1(input.generatedRootEntrySlot)
      : (routeOwner ?? refuse("route-ownership", "routes")));
  const projection: NativeRouterTreeProjection = freeze({
    emission: freeze({
      syntheticRoot: routes.syntheticRoot,
      owner,
      queryReferences: queryReferenceEmissionPlans(input),
      authoredRouteSourceSlots: authoredRouteSourceSlots(
        routes,
        routeOwner?.slot ?? fileOwner?.routerSlot,
      ),
      authoredPreloadOwnerSlots:
        fileOwner === undefined
          ? authoredPreloadOwnerSlots(context, rows)
          : freezeList(
              [...new Set(routes.entries.flatMap((entry) => entry.preloadOwnerSlot ?? []))].sort(
                canonicalBytewiseCompare,
              ),
            ),
      preloadCalls: preloadCallEmissionPlans(input, reads, routeOwnersByUse),
      components:
        fileOwner === undefined
          ? componentEmissionPlans(context, rows)
          : fileComponentEmissionPlans(context, routes, fileOwner),
      ...(fileOwner === undefined
        ? {}
        : { filePages: fileRouteEmissionPlans(context, routes, input.routing) }),
    }),
    tree: freeze({
      kind: "native-router-tree",
      root: tree,
      routes: treeRoutes,
      preloadFunctions: freezeList(
        [...preloadFunctions.values()].sort((left, right) =>
          canonicalBytewiseCompare(left.routeId, right.routeId),
        ),
      ),
    }),
    routes: freezeList(routeRecords),
    reads: freezeList(
      [...reads].sort(
        (left, right) =>
          canonicalBytewiseCompare(left.ownerId, right.ownerId) ||
          canonicalBytewiseCompare(left.occurrence, right.occurrence) ||
          canonicalBytewiseCompare(left.queryUseSiteId, right.queryUseSiteId),
      ),
    ),
    activeView: activeViewFor(reads, routes),
    classifications: freezeList(
      [...classifications].sort(
        (left, right) =>
          canonicalBytewiseCompare(left.read.ownerId, right.read.ownerId) ||
          canonicalBytewiseCompare(left.read.occurrence, right.read.occurrence) ||
          canonicalBytewiseCompare(left.read.queryUseSiteId, right.read.queryUseSiteId),
      ),
    ),
    serverRoster,
    clientRoster,
    serverPreloadRoster,
    routePreloadRoster,
    clientQueryRoster,
  });
  return admitNativeRouterTreeProjection(projection);
}

/**
 * The page-tree owner kind of the witness's shared route projection: `file-routes` with file pages
 * and their router root, `declaration` when the project declares a `createRouter` table (a
 * resolved row, whose single owner the tree proves), else `generated-root`, for which the
 * caller supplies the client entry. File pages without their root refuse with the snapshot's code;
 * an API-only route directory without a root has no page tree and takes the generated root.
 */
export function nativeRouterWitnessOwnerKindV1(
  witness: NativeSolidDataCompileWitness,
): NativeRouteRootOwnerV1["kind"] {
  const projection = witness.routeProjection;
  // File pages never fall back to a generated root: without their one router root the snapshot
  // carries KST_ROUTER_ROOT_CONFLICT or KST_ROUTER_ROOT_MISSING, and this refuses with it.
  if (nativeRouteFilePagesV1(witness.routing)) {
    if (projection.owner?.kind !== "file-routes") refuseFileRoutesV1(witness.routing, projection);
    return "file-routes";
  }
  return projection.rows.some((route) => route.row.kind === "route")
    ? "declaration"
    : "generated-root";
}

/** Convenience seam for compile callers that retain the nominal compile witness. */
const WITNESS_TREES = new WeakMap<
  NativeSolidDataCompileWitness,
  Readonly<{
    entry: string | undefined;
    tree: NativeRouterTreeProjection;
  }>
>();

/**
 * The tree a frame's retention derived last: the witness rows it joined, the project's module
 * paths and every module read it made ({@link TreeReadV1}).
 */
interface RetainedRouterTreeV1 {
  readonly rows: RouterTreeRowsV1;
  readonly paths: readonly string[];
  readonly reads: readonly TreeReadV1[];
  readonly tree: NativeRouterTreeProjection;
}

type RouterTreeRowsV1 = Omit<DeriveNativeRouterTreeInput, "project" | "view" | "frame">;

const RETAINED_ROUTER_TREE = "native-router-tree";

/** The witness rows a Router tree joins, with the generated root's entry slot. */
function routerTreeRowsV1(
  witness: NativeSolidDataCompileWitness,
  generatedRootEntrySlot: SlotId | undefined,
): RouterTreeRowsV1 {
  return Object.freeze({
    queryCensus: witness.census,
    serverReferences: witness.serverReferences,
    serverOperations: witness.serverOperations,
    routePreloadQueries: witness.routePreloadQueries,
    optimisticMappings: optimisticMappingsOfCompileWitness(witness),
    routing: witness.routing,
    routes: witness.routeProjection,
    ...(generatedRootEntrySlot === undefined ? {} : { generatedRootEntrySlot }),
  });
}

/** The module reads a frame's derivation of each tree recorded ({@link TreeReadV1}). */
const TREE_READS = new WeakMap<NativeRouterTreeProjection, readonly TreeReadV1[]>();

/** The module a tree read reads. */
function treeReadPathV1(read: TreeReadV1): string | undefined {
  return read.kind === "owner" ? targetPath(read.target) : read.path;
}

/** A Router tree an attempt took, with the witness and entry slot it was taken for. */
export interface NativeRouterTreeTakenV1 {
  readonly witness: NativeSolidDataCompileWitness;
  readonly generatedRootEntrySlot: SlotId | undefined;
  readonly tree: NativeRouterTreeProjection;
}

/**
 * `prior.tree` for `witness`, taken by reference, or undefined: the predecessor attempt's tree,
 * when every input of its derivation is equal. The tree is a function of the witness rows it joins
 * ({@link routerTreeRowsV1}), the project's module paths and what it read of the modules
 * ({@link TreeReadV1}, recorded when a frame derived it). The caller establishes the module paths
 * equal. `affected` holds every module whose NF or native-fact rows may differ from
 * `prior.witness`'s project: the changed modules and every module whose resolved rows read one (a
 * module's rows are a function of its NF and the NF of the modules it reads,
 * `NativeFactsViewV1.reads`). Reads of other modules see what they saw then; reads of `affected`
 * modules are taken again. Under `KARST_REUSE_ASSERT` the tree is derived too, and a difference
 * throws.
 */
export function carriedNativeRouterTreeV1(
  witness: NativeSolidDataCompileWitness,
  generatedRootEntrySlot: SlotId | undefined,
  prior: NativeRouterTreeTakenV1,
  affected: ReadonlySet<string>,
): NativeRouterTreeProjection | undefined {
  const reads = TREE_READS.get(prior.tree);
  if (reads === undefined) return undefined;
  const rows = routerTreeRowsV1(witness, generatedRootEntrySlot);
  if (!sameValueV1(routerTreeRowsV1(prior.witness, prior.generatedRootEntrySlot), rows))
    return undefined;
  const view = nativeFactsViewOfCompileWitnessV1(witness);
  const context = treeContext(witness.project, view);
  if (
    !treeReadsHoldV1(
      context,
      reads.filter((read) => affected.has(treeReadPathV1(read) ?? "")),
    )
  )
    return undefined;
  if (reuseAssertEnabled()) {
    const derived = deriveNativeRouterTree({ ...rows, project: witness.project, view });
    const difference = firstServerAnalysisDifferenceV1(prior.tree, derived);
    if (difference !== undefined) {
      throw new Error(
        `the carried Router tree differs from its derivation at ${difference} (KARST_REUSE_ASSERT)`,
      );
    }
  }
  workCount("service.native-router-tree.carried");
  WITNESS_TREES.set(witness, { entry: generatedRootEntrySlot, tree: prior.tree });
  return prior.tree;
}

/** A construction closure an attempt checked: its tree and the modules whose NF it read. */
export interface NativeRouterConstructionClosureTakenV1 {
  readonly tree: NativeRouterTreeProjection;
  readonly reads: ReadonlySet<string>;
  readonly slots: readonly SlotId[];
}

/**
 * The construction closure of `projection` over `project` ({@link deriveNativeRouterConstructionClosure}),
 * or `prior`'s, taken by reference when its inputs are equal: `projection` is `prior`'s tree (so
 * its emission plan is too) and no module of `changed` is one whose NF it read. Its other input,
 * the declaration index's rows, is a function of every module's declarations without their nodes,
 * which the caller establishes equal to `prior`'s project. Under `KARST_REUSE_ASSERT` a taken
 * closure is derived too, and a difference throws.
 */
export function nativeRouterConstructionClosureV1(
  project: NormProject,
  projection: NativeRouterTreeProjection,
  prior?: Readonly<{
    closure: NativeRouterConstructionClosureTakenV1;
    changed: ReadonlySet<string>;
  }>,
): NativeRouterConstructionClosureTakenV1 {
  if (
    prior !== undefined &&
    prior.closure.tree === projection &&
    ![...prior.changed].some((path) => prior.closure.reads.has(path))
  ) {
    if (reuseAssertEnabled()) {
      const slots = deriveNativeRouterConstructionClosure(project, projection);
      if (!sameValueV1(slots, prior.closure.slots)) {
        throw new Error(
          "the carried construction closure differs from its derivation (KARST_REUSE_ASSERT)",
        );
      }
    }
    workCount("service.native-router-construction-closure.carried");
    return prior.closure;
  }
  const reads = new Set<string>();
  const slots = deriveNativeRouterConstructionClosure(project, projection, undefined, reads);
  return Object.freeze({ tree: projection, reads, slots });
}

export function deriveNativeRouterTreeFromWitness(
  input: DeriveNativeRouterTreeFromWitnessInput,
): NativeRouterTreeProjection {
  const prior = WITNESS_TREES.get(input.witness);
  if (prior !== undefined && prior.entry === input.generatedRootEntrySlot) return prior.tree;
  const rows = routerTreeRowsV1(input.witness, input.generatedRootEntrySlot);
  const view = nativeFactsViewOfCompileWitnessV1(input.witness);
  const derive: DeriveNativeRouterTreeInput = {
    ...rows,
    project: input.witness.project,
    view,
    ...(input.frame === undefined ? {} : { frame: input.frame }),
  };
  const frame = input.frame;
  let tree: NativeRouterTreeProjection;
  if (frame === undefined) tree = deriveNativeRouterTree(derive);
  else {
    // The tree is a function of the witness rows, the module paths and what it read of the
    // modules: an edit that changes none of them (a JSX text edit beside a route table) keeps it.
    const retained = frame.shared<RetainedRouterTreeV1>(RETAINED_ROUTER_TREE);
    const current = treeContext(input.witness.project, view, frame);
    if (
      retained !== undefined &&
      retained.paths.length === current.paths.length &&
      retained.paths.every((path, index) => path === current.paths[index]) &&
      sameValueV1(retained.rows, rows) &&
      treeReadsHoldV1(current, retained.reads)
    ) {
      workCount("service.native-router-tree.reused");
      tree = retained.tree;
    } else {
      workCount("service.native-router-tree.derived");
      const reads: TreeReadV1[] = [];
      const context = treeContext(input.witness.project, view, frame, reads);
      tree = deriveNativeRouterTreeInV1(context, derive);
      TREE_READS.set(tree, Object.freeze(reads));
      frame.share<RetainedRouterTreeV1>(
        RETAINED_ROUTER_TREE,
        Object.freeze({ rows, paths: context.paths, reads: Object.freeze(reads), tree }),
        4096 + 256 * (reads.length + tree.reads.length + tree.routes.length),
      );
    }
  }
  WITNESS_TREES.set(input.witness, { entry: input.generatedRootEntrySlot, tree });
  return tree;
}

function flattenTree(root: NativeRouterTreeNode): readonly NativeRouterTreeNode[] {
  const rows: NativeRouterTreeNode[] = [];
  const visit = (node: NativeRouterTreeNode): void => {
    rows.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return Object.freeze(
    rows.sort((left, right) => canonicalBytewiseCompare(left.routeId, right.routeId)),
  );
}

/**
 * Re-admit a Router tree projection immediately before a later producer consumes it.
 * This is intentionally independent of `@karst/atlas`: the data-operation assembly alone owns
 * complete artifact assembly, while this gate catches a planted roster loss at
 * the sidecar boundary.
 */
export function admitNativeRouterTreeProjection(
  projection: NativeRouterTreeProjection,
): NativeRouterTreeProjection {
  if (
    projection === null ||
    typeof projection !== "object" ||
    projection.tree === undefined ||
    projection.emission === undefined ||
    !Array.isArray(projection.emission.queryReferences) ||
    !Array.isArray(projection.emission.authoredRouteSourceSlots) ||
    !Array.isArray(projection.emission.authoredPreloadOwnerSlots) ||
    !Array.isArray(projection.emission.preloadCalls) ||
    !Array.isArray(projection.emission.components) ||
    !Array.isArray(projection.routes) ||
    !Array.isArray(projection.reads) ||
    !Array.isArray(projection.activeView) ||
    !Array.isArray(projection.classifications) ||
    !Array.isArray(projection.serverRoster) ||
    !Array.isArray(projection.clientRoster) ||
    !Array.isArray(projection.serverPreloadRoster) ||
    !Array.isArray(projection.routePreloadRoster) ||
    !Array.isArray(projection.clientQueryRoster)
  )
    refuse("malformed-tree", "projection");
  const authoredRouteSources = new Set<string>();
  for (const sourceSlot of projection.emission.authoredRouteSourceSlots) {
    if (
      typeof sourceSlot !== "string" ||
      sourceSlot.length === 0 ||
      authoredRouteSources.has(sourceSlot)
    ) {
      refuse("malformed-tree", "authored-route-source");
    }
    authoredRouteSources.add(sourceSlot);
  }
  const authoredPreloadOwners = new Set<string>();
  for (const ownerSlot of projection.emission.authoredPreloadOwnerSlots) {
    if (
      typeof ownerSlot !== "string" ||
      ownerSlot.length === 0 ||
      authoredPreloadOwners.has(ownerSlot)
    ) {
      refuse("malformed-tree", "authored-preload-owner");
    }
    authoredPreloadOwners.add(ownerSlot);
  }
  const owner = projection.emission.owner;
  if (
    owner === null ||
    typeof owner !== "object" ||
    (owner.kind === "generated-root"
      ? typeof owner.entrySlot !== "string" || owner.entrySlot.length === 0
      : owner.kind === "file-routes"
        ? typeof owner.routerSlot !== "string" ||
          owner.routerSlot.length === 0 ||
          projection.emission.filePages === undefined
        : owner.kind !== "declaration" || typeof owner.slot !== "string" || owner.slot.length === 0)
  ) {
    refuse("malformed-tree", "generated-root-entry");
  }
  if (owner.kind !== "file-routes" && projection.emission.filePages !== undefined)
    refuse("malformed-tree", "file-pages");
  const routesById = new Map<string, NativeRouteRecord>();
  const parents = new Set<string>();
  for (const route of projection.routes) {
    if (routesById.has(route.routeId)) refuse("duplicate-route", route.routeId);
    routesById.set(route.routeId, route);
    if (route.parentRouteId !== undefined) {
      if (route.parentRouteId === route.routeId) refuse("route-cycle", route.routeId);
      parents.add(route.parentRouteId);
      if (
        !routesById.has(route.parentRouteId) &&
        !projection.routes.some((candidate) => candidate.routeId === route.parentRouteId)
      ) {
        refuse("missing-route", route.parentRouteId);
      }
    }
  }
  const roots = projection.routes.filter((route) => route.parentRouteId === undefined);
  if (roots.length !== 1) refuse("route-root", "routes");
  for (const route of projection.routes) {
    if (route.parentRouteId === undefined) continue;
    let cursor: string | undefined = route.routeId;
    const seen = new Set<string>();
    let reachedRoot = false;
    while (cursor !== undefined) {
      if (seen.has(cursor)) refuse("route-cycle", route.routeId);
      seen.add(cursor);
      const current = routesById.get(cursor);
      if (current === undefined) refuse("missing-route", cursor);
      if (current.parentRouteId === undefined) {
        reachedRoot = true;
        break;
      }
      cursor = current.parentRouteId;
    }
    if (!reachedRoot) refuse("route-root", route.routeId);
  }
  const visitedTreeNodes = new Set<string>();
  const visitingTreeNodes = new Set<string>();
  const visitTree = (node: NativeRouterTreeNode, parentRouteId: string | undefined): void => {
    if (visitingTreeNodes.has(node.routeId)) refuse("route-cycle", node.routeId);
    if (visitedTreeNodes.has(node.routeId)) refuse("duplicate-route", node.routeId);
    const route = routesById.get(node.routeId);
    if (route === undefined) refuse("missing-route", node.routeId);
    if (
      node.parentRouteId !== parentRouteId ||
      route.parentRouteId !== node.parentRouteId ||
      route.pathContract !== node.pathContract ||
      route.preloadSiteId !== node.preloadSiteId
    )
      refuse("malformed-tree", node.routeId);
    const expectedClassification: NativeRouterRouteClassification =
      node.parentRouteId === undefined ? "root" : node.children.length === 0 ? "leaf" : "layout";
    if (node.classification !== expectedClassification) {
      refuse("malformed-tree", node.routeId);
    }
    visitingTreeNodes.add(node.routeId);
    visitedTreeNodes.add(node.routeId);
    for (const child of node.children) visitTree(child, node.routeId);
    visitingTreeNodes.delete(node.routeId);
  };
  visitTree(projection.tree.root, undefined);
  const readsByUse = new Map<string, NativeQueryReadRecord>();
  const positions = new Set<string>();
  for (const read of projection.reads) {
    if (readsByUse.has(read.queryUseSiteId)) refuse("duplicate-read", read.queryUseSiteId);
    const position = `${read.ownerId}\0${read.occurrence}`;
    if (positions.has(position)) refuse("duplicate-read", read.occurrence);
    positions.add(position);
    if (!Array.isArray(read.ownerRouteIds)) refuse("missing-route", read.queryUseSiteId);
    // Only an ordinary-revalidation read has no owner route: it belongs to no active view.
    if (read.settlement === "ordinary-revalidation") {
      if (read.ownerRouteIds.length !== 0) refuse("route-ownership", read.queryUseSiteId);
    } else if (read.ownerRouteIds.length === 0) refuse("missing-route", read.queryUseSiteId);
    for (const [index, routeId] of read.ownerRouteIds.entries()) {
      if (!routesById.has(routeId)) refuse("missing-route", routeId);
      if (index > 0 && canonicalBytewiseCompare(read.ownerRouteIds[index - 1]!, routeId) >= 0) {
        refuse("malformed-tree", read.queryUseSiteId);
      }
    }
    if (read.settlement === "route-preload" && read.ownerRouteIds.length !== 1) {
      refuse("route-ownership", read.queryUseSiteId);
    }
    if (read.settlement !== "route-preload" && read.arguments.length !== 0) {
      refuse("settlement-arguments", read.queryUseSiteId);
    }
    readsByUse.set(read.queryUseSiteId, read);
  }
  const expectedPreloadUses = new Map(
    projection.reads
      .filter((read) => read.settlement === "route-preload")
      .map((read) => [read.queryUseSiteId, read] as const),
  );
  const emittedPreloadUses = new Set<string>();
  for (const call of projection.emission.preloadCalls) {
    const read = expectedPreloadUses.get(call.queryUseSiteId);
    if (
      emittedPreloadUses.has(call.queryUseSiteId) ||
      read === undefined ||
      call.queryId !== read.queryId ||
      call.queryVersion !== read.queryVersion ||
      JSON.stringify(call.arguments) !== JSON.stringify(read.arguments)
    )
      refuse("roster-disagreement", call.queryUseSiteId);
    emittedPreloadUses.add(call.queryUseSiteId);
  }
  if (emittedPreloadUses.size !== expectedPreloadUses.size) {
    refuse("roster-disagreement", "preload-emission");
  }
  const classificationUses = new Set<string>();
  for (const row of projection.classifications) {
    if (classificationUses.has(row.read.queryUseSiteId))
      refuse("duplicate-read", row.read.queryUseSiteId);
    if (!readsByUse.has(row.read.queryUseSiteId))
      refuse("missing-query-use", row.read.queryUseSiteId);
    classificationUses.add(row.read.queryUseSiteId);
  }
  if (classificationUses.size !== readsByUse.size) refuse("missing-query-use", "classifications");
  const treeRouteIds = new Set(projection.tree.routes.map((route) => route.routeId));
  if (treeRouteIds.size !== projection.tree.routes.length) refuse("duplicate-route", "tree.routes");
  if (treeRouteIds.size !== routesById.size) refuse("malformed-tree", "tree.routes");
  if (visitedTreeNodes.size !== treeRouteIds.size) refuse("malformed-tree", "tree.routes");
  for (const route of projection.routes) {
    if (!treeRouteIds.has(route.routeId)) refuse("malformed-tree", route.routeId);
  }
  for (const routeId of treeRouteIds) {
    if (!visitedTreeNodes.has(routeId)) refuse("malformed-tree", routeId);
  }
  if (!treeRouteIds.has(projection.tree.root.routeId)) refuse("malformed-tree", "tree.root");
  const leafIds = new Set(
    projection.routes.filter((route) => !parents.has(route.routeId)).map((route) => route.routeId),
  );
  for (const read of projection.reads) {
    const activeOwnersByLeaf = new Set<string>();
    for (const ownerRouteId of read.ownerRouteIds) {
      for (const leafId of leafIds) {
        const chain = new Set<string>();
        let cursor: string | undefined = leafId;
        while (cursor !== undefined) {
          chain.add(cursor);
          cursor = routesById.get(cursor)?.parentRouteId;
        }
        if (!chain.has(ownerRouteId)) continue;
        if (activeOwnersByLeaf.has(leafId)) refuse("active-view", read.queryUseSiteId);
        activeOwnersByLeaf.add(leafId);
      }
    }
  }
  const expectedActive = new Set<string>();
  for (const leafId of leafIds) {
    const chain = new Set<string>();
    let cursor: string | undefined = leafId;
    while (cursor !== undefined) {
      chain.add(cursor);
      cursor = routesById.get(cursor)?.parentRouteId;
    }
    for (const read of projection.reads) {
      if (
        read.settlement !== "ordinary-revalidation" &&
        read.ownerRouteIds.some((routeId: string) => chain.has(routeId))
      ) {
        expectedActive.add(`${leafId}\0${read.queryUseSiteId}`);
      }
    }
  }
  const actualActive = new Set<string>();
  for (const row of projection.activeView) {
    const key = `${row.leafRouteId}\0${row.queryUseSiteId}`;
    if (actualActive.has(key)) refuse("active-view", key);
    if (!leafIds.has(row.leafRouteId)) refuse("active-view", row.leafRouteId);
    if (!readsByUse.has(row.queryUseSiteId)) refuse("missing-query-use", row.queryUseSiteId);
    if (!expectedActive.has(key)) refuse("active-view", key);
    actualActive.add(key);
  }
  if (actualActive.size !== expectedActive.size) {
    for (const key of expectedActive) {
      if (!actualActive.has(key)) refuse("active-view", key);
    }
    refuse("active-view", "activeView");
  }
  const server = projection.serverRoster.map(rosterIdentity).sort(canonicalBytewiseCompare);
  const client = projection.clientRoster.map(rosterIdentity).sort(canonicalBytewiseCompare);
  if (server.length !== client.length || server.some((row, index) => row !== client[index])) {
    refuse("roster-disagreement", "server/client");
  }
  const expectedRosterEntries = canonicalRoster(projection.reads.map(rosterEntry));
  const expectedRoster = expectedRosterEntries.map(rosterIdentity).sort(canonicalBytewiseCompare);
  if (
    server.length !== expectedRoster.length ||
    server.some((row, index) => row !== expectedRoster[index])
  ) {
    refuse("roster-disagreement", "projection");
  }
  const serverPreload = projection.serverPreloadRoster
    .map(rosterIdentity)
    .sort(canonicalBytewiseCompare);
  const clientQuery = projection.clientQueryRoster
    .map(rosterIdentity)
    .sort(canonicalBytewiseCompare);
  if (
    serverPreload.length !== expectedRoster.length ||
    serverPreload.some((row, index) => row !== expectedRoster[index])
  ) {
    refuse("roster-disagreement", "server-preload");
  }
  if (
    clientQuery.length !== expectedRoster.length ||
    clientQuery.some((row, index) => row !== expectedRoster[index])
  ) {
    refuse("roster-disagreement", "client-query");
  }
  const expectedRoutePreload = expectedRosterEntries
    .filter((row) => row.settlement === "route-preload")
    .map(rosterIdentity)
    .sort(canonicalBytewiseCompare);
  const routePreload = projection.routePreloadRoster
    .map(rosterIdentity)
    .sort(canonicalBytewiseCompare);
  if (
    routePreload.length !== expectedRoutePreload.length ||
    routePreload.some((row, index) => row !== expectedRoutePreload[index])
  ) {
    refuse("roster-disagreement", "route-preload");
  }
  return projection;
}
