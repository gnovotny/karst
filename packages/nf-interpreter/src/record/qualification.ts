import { hashCanonicalId } from "@karst/crypto";
import { canonicalJsonEqual, canonicalJsonText } from "@karst/crypto/canonical-json";
import {
  ASYNC_ATOM,
  ASYNC_GENERATOR_ATOM,
  FOR_AWAIT_ATOM,
  GENERATOR_ATOM,
  KINDS,
  OPTIONAL_CHAIN_ATOM,
  platformSlotOf,
  DETERMINISTIC_STDLIB_GLOBAL_NAMES,
  chainNonNullAssertionCount,
  assignmentWrites,
  childAt,
  assignPatternItems,
  isAssignPattern,
  childCount,
  collectDeclFreeReferences,
  encodeSharedNfExecutionProfile,
  resolveModuleExecutionSelection,
  declarationLocalNames,
  forEachChild,
  forEachRuntimeChild,
  isRuntimeChild,
  someChild,
  someRuntimeChild,
  nativeDataDeclarationParts,
  callParams,
  paramListBindingNames,
  TYPE_KINDS,
  walkLexicalScopes,
  type LinkedBinding,
  type NfDiagnostic,
  type NfExecutionProfile,
  type NfExternalTargetDescriptor,
  type NfRecordView,
  type PartitionManifest,
  type RelaxedNfExecutionProfile,
  type MeteredResourcePosture,
  type NormKind,
  type NormNode,
  type ResourcePosture,
  type SharedNfExecutionProfile,
  type InterpreterProfile,
  type NfRecordProfileV1,
  type NfUnitV1,
  type NfRecordV1,
  type SharedCallGrant,
  type SharedHostBinding,
  moduleStatements,
  deeplyFrozen,
  sameHostBindingV1,
  unwrapAsExpr,
} from "@karst/nf-core";
import {
  ArrayLit,
  ArrayPattern,
  Arrow,
  AsExpr,
  Assign,
  AssignDefault,
  AssignPatternProp,
  AssignRest,
  Attr,
  Await,
  Block,
  BoolLit,
  Call,
  ChainCall,
  ChainIndex,
  ChainMember,
  ChainSegment,
  ClassComputedField,
  ClassComputedMethod,
  ClassConstructor,
  ClassDecl,
  ClassField,
  ComponentDecl,
  ComponentPropsParam,
  CollectionDecl,
  ComputedMethodProp,
  Cond,
  EnumDecl,
  Element,
  ExprStmt,
  Case,
  Default,
  For,
  SwitchStmt,
  ForOf,
  Fragment,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  Ident,
  If,
  Index,
  InlineServerFunction,
  Logical,
  Member,
  MethodProp,
  Missing,
  New,
  NonNull,
  NumLit,
  ObjectPattern,
  OptionalChain,
  Param,
  PatternDefault,
  PatternParam,
  PatternProp,
  PrivateMember,
  Prop,
  PropRead,
  RefWire,
  RestElement,
  Return,
  RouterClientActionDecl,
  RouterClientQueryDecl,
  RouterServerActionDecl,
  RouterServerQueryDecl,
  Spread,
  StrLit,
  Throw,
  Try,
  Unary,
  Update,
  VarDecl,
  While,
} from "@karst/nf-core/nodes";
import { isJsxComponentTag } from "../evaluator/interp";
import {
  isRelaxedAmbientCallable,
  isRelaxedAmbientConstructible,
  RELAXED_AMBIENT_TABLES,
  relaxedAmbientRowsByName,
  relaxedAmbientTable,
  type RelaxedAmbientRow,
} from "../evaluator/relaxed-ambient";
import {
  relaxedJsxConditionRefusal,
  type PropReadIsMember,
  type RelaxedJsxPosition,
} from "../evaluator/relaxed-jsx-shape";
import { type NfRecordId, type NfUnitId } from "@karst/atlas";
import type { AdmittedNfRecord } from "./admission";
import {
  freeModuleReferences,
  partitionStatements,
  profileDescriptorDiagnostic,
} from "./link-support";
import { withChanges } from "./layered-map";
import { nfRecordChangesSince } from "./nf-record";
import { jsxConfidenceRefusals, namespaceImportBelow } from "./jsx-confidence";
import { nfViewPiecesOf, type NfViewUnitPieces } from "./record-view";
import {
  nfProjectionModules,
  type NfModuleProjectionRows,
  type NfProjections,
} from "./nf-projections";
import {
  sharedAdmissionHostRegistry,
  sharedHostRegistrySlot,
  type SharedHostRegistrySlot,
} from "./shared-bindings";
import { reuseAssertEnabled, workCount, workTimed, workUnobserved } from "@karst/crypto/work";
import {
  admittedEntriesByPath,
  admittedRecords,
  admittedUnitIds,
  bindingKey,
  canonicalDiagnostics,
  compareText,
  executionProfileInput,
  executionProfileV1,
  type ExecutionProfileV1,
  forgedHandleDiagnostic,
  hostAuthorityRefusals,
  hostAuthorityTables,
  type HostAuthorityTables,
  type HostCheckedBinding,
  type HostModuleFacts,
  ownDataSnapshot,
  qualificationDiagnostic,
  type QualifiedSharedNfExecution,
  qualifyHostModule,
  sameBytes,
  sameKeys,
  MODULE_SCOPE_ACTION_REPLACEMENT,
  SERVER_FORM_REPLACEMENT,
  serverFormDiagnostic,
  sharedExecutionId,
  sharedExecutions,
  viewExecutionTargets,
} from "./host-qualification";

const DECLARATION_GRAIN_ABI = "nf-declaration-grain/2";

type KindPosture = "supported" | "unsupported-construct";

/** Closed profile posture. A new NormKind is a compile error until classified. */
export const BOUNDED_NF_SERVER_V1_KIND_POSTURE: Readonly<Record<NormKind, KindPosture>> =
  Object.freeze({
    Module: "supported",
    Block: "supported",
    Missing: "supported",
    // Catalog metadata is outside executable walks.
    Instance: "supported",
    InstanceMember: "supported",
    Assembly: "supported",
    VarDecl: "supported",
    ExprStmt: "supported",
    Return: "supported",
    If: "supported",
    While: "supported",
    ForOf: "supported",
    For: "supported",
    VarDeclList: "supported",
    SwitchStmt: "supported",
    Case: "supported",
    Default: "supported",
    Break: "supported",
    Continue: "supported",
    FuncDecl: "supported",
    InlineServerCallableDecl: "supported",
    // Refused where reachable (`validateReachableServerValues`), as before its split.
    InlineServerFunction: "supported",
    CoreActionDecl: "unsupported-construct",
    RouterClientActionDecl: "unsupported-construct",
    RouterServerActionDecl: "unsupported-construct",
    RouterClientQueryDecl: "unsupported-construct",
    RouterServerQueryDecl: "unsupported-construct",
    TypeAliasDecl: "unsupported-construct",
    InterfaceDecl: "unsupported-construct",
    InterfaceHeritageList: "unsupported-construct",
    InterfaceMembers: "unsupported-construct",
    ImportDecl: "unsupported-construct",
    NamespaceImportDecl: "unsupported-construct",
    SideEffectImport: "unsupported-construct",
    ComponentDecl: "unsupported-construct",
    ComponentParams: "unsupported-construct",
    ComponentPropsParam: "unsupported-construct",
    Ident: "supported",
    This: "unsupported-construct",
    // The gate refuses every strict environment read first (KST_STRICT_MODULE_READS_ENV).
    ImportMetaEnv: "unsupported-construct",
    NumLit: "supported",
    StrLit: "supported",
    BoolLit: "supported",
    NullLit: "supported",
    TemplateLit: "supported",
    TaggedTemplate: "unsupported-construct",
    Unary: "supported",
    Await: "unsupported-construct",
    Yield: "unsupported-construct",
    Binary: "supported",
    Logical: "supported",
    Cond: "supported",
    Assign: "supported",
    Update: "supported",
    Call: "supported",
    CollectionDecl: "supported",
    DynamicImport: "unsupported-construct",
    Member: "supported",
    Index: "supported",
    OptionalChain: "supported",
    ChainMember: "supported",
    ChainIndex: "supported",
    ChainCall: "supported",
    Arrow: "supported",
    FunctionExpr: "supported",
    ParamList: "supported",
    Param: "supported",
    PatternParam: "supported",
    ObjectLit: "supported",
    Prop: "supported",
    // Object methods refuse as `object-method` (`validateKindsAndInputMutation`).
    MethodProp: "supported",
    ComputedProp: "supported",
    ComputedMethodProp: "supported",
    ArrayLit: "supported",
    TypeAnn: "supported",
    // Type space: annotations, like their `TypeAnn`.
    ComputedPatternProp: "supported",
    TypeRef: "supported",
    TypeKeyword: "supported",
    LiteralType: "supported",
    TemplateType: "supported",
    UnionType: "supported",
    IntersectionType: "supported",
    ArrayType: "supported",
    TupleType: "supported",
    OptionalType: "supported",
    RestType: "supported",
    NamedTupleMember: "supported",
    FunctionType: "supported",
    ConstructorType: "supported",
    ObjectType: "supported",
    PropertySig: "supported",
    MethodSig: "supported",
    GetterSig: "supported",
    SetterSig: "supported",
    CallSig: "supported",
    ConstructSig: "supported",
    IndexSig: "supported",
    ComputedPropertySig: "supported",
    ComputedMethodSig: "supported",
    ComputedGetterSig: "supported",
    ComputedSetterSig: "supported",
    ComputedName: "supported",
    TypeOperator: "supported",
    IndexedAccessType: "supported",
    ConditionalType: "supported",
    InferType: "supported",
    MappedType: "supported",
    TypeQuery: "supported",
    ImportType: "supported",
    ImportAttrs: "supported",
    ThisType: "supported",
    TypePredicate: "supported",
    TypeArgs: "supported",
    // Generic declarations are outside the bounded server profile.
    TypeParams: "unsupported-construct",
    TypeParam: "unsupported-construct",
    AsExpr: "unsupported-construct",
    NonNull: "unsupported-construct",
    Element: "supported",
    AttrList: "supported",
    // JSX fragments are representation-only for the compiled Solid vehicle;
    // NF has no fragment runtime semantics and must refuse before
    // activation rather than selecting a fallback executor.
    Fragment: "unsupported-construct",
    Attr: "supported",
    SpreadAttr: "unsupported-construct",
    JsxText: "supported",
    RefWire: "supported",
    PropRead: "unsupported-construct",
    New: "supported",
    Throw: "supported",
    Try: "supported",
    Spread: "supported",
    ArrayPattern: "supported",
    ObjectPattern: "supported",
    PatternProp: "supported",
    PatternDefault: "supported",
    RestElement: "supported",
    // Strict code holds no class.
    ClassDecl: "unsupported-construct",
    ClassField: "unsupported-construct",
    ClassMethod: "unsupported-construct",
    ClassConstructor: "unsupported-construct",
    Super: "unsupported-construct",
    // The strict stdlib has no regex surface.
    RegexLit: "unsupported-construct",
    // Destructuring assignment: only the relaxed profile evaluates it.
    AssignArrayPattern: "unsupported-construct",
    AssignObjectPattern: "unsupported-construct",
    AssignPatternProp: "unsupported-construct",
    AssignDefault: "unsupported-construct",
    AssignRest: "unsupported-construct",
    // Strict code holds no enum: the relaxed profile builds its object.
    EnumDecl: "unsupported-construct",
    EnumMember: "unsupported-construct",
    // `declare global` is erased; strict code holds no type declaration below its module.
    GlobalAugmentation: "unsupported-construct",
    AmbientVar: "unsupported-construct",
    // `#private` and computed class members: strict code holds no class.
    PrivateMember: "unsupported-construct",
    ClassComputedField: "unsupported-construct",
    ClassComputedMethod: "unsupported-construct",
    // Overload signatures are erased; strict code holds no class or type-only declaration.
    ClassMethodOverload: "unsupported-construct",
    FuncOverload: "unsupported-construct",
  });

/**
 * Strict-refused kinds the relaxed profile evaluates: their KST_EXECUTION_PROFILE_UNSUPPORTED repair names the relaxed
 * profile's module directive. Strict code holds no class, binds no receiver and declares no type
 * below its module.
 */
const RELAXED_PROFILE_KINDS: ReadonlySet<NormKind> = new Set<NormKind>([
  "This",
  "ClassDecl",
  "ClassField",
  "ClassMethod",
  "ClassConstructor",
  "ClassComputedField",
  "ClassComputedMethod",
  "PrivateMember",
  "Super",
  "RegexLit",
  "EnumDecl",
  "EnumMember",
  // A type declaration in a function body: the relaxed profile erases it.
  "TypeAliasDecl",
  "InterfaceDecl",
  // Overload signatures and `declare global`: the relaxed profile erases them.
  "ClassMethodOverload",
  "FuncOverload",
  "GlobalAugmentation",
  "AmbientVar",
]);

const PROFILE_KEYS = Object.freeze([
  "activationResources",
  "capabilityPolicyId",
  "externalCallAbi",
  "externalTargetTrust",
  "id",
  "interpreterAbi",
  "interpreterAmbientAuthority",
  "invocationResources",
  "projection",
  "workerEnvironmentAbi",
]);
const RESOURCE_KEYS = Object.freeze([
  "allocation",
  "deadlineMs",
  "externalMetering",
  "fuel",
  "nfMetering",
]);

const MUTATING_METHODS = new Set([
  "add",
  "clear",
  "copyWithin",
  "delete",
  "fill",
  "pop",
  "push",
  "reverse",
  "set",
  "shift",
  "sort",
  "splice",
  "unshift",
]);

/** Owner-addressed bridge for incremental claim extraction. */
export function admittedNfEntriesAtPathV1(
  handle: AdmittedNfRecord,
  path: string,
  observe?: (visitedPath: string) => void,
): readonly NfRecordView["entries"][number][] | undefined {
  observe?.(path);
  return admittedEntriesByPath.get(handle)?.get(path);
}

export interface QualifiedNfClaimOwnerV1 {
  readonly execution: QualifiedSharedNfExecution;
  readonly view: NfRecordView;
  readonly profile: SharedNfExecutionProfile;
  readonly executionId: string;
}

/** Package claim bridge for a host-composed or issuer execution; a forged handle has none. */
export function qualifiedNfClaimOwnerV1(
  execution: QualifiedSharedNfExecution,
): QualifiedNfClaimOwnerV1 | undefined {
  const shared = sharedExecutions.get(execution) ?? issuerExecutions.get(execution);
  return shared === undefined
    ? undefined
    : Object.freeze({
        execution,
        view: shared.view,
        profile: shared.profile,
        executionId: execution.executionId,
      });
}

function ownDataArraySnapshot(value: unknown): readonly unknown[] | undefined {
  try {
    if (!Array.isArray(value)) return undefined;
    if (Object.getPrototypeOf(value) !== Array.prototype) return undefined;
    const descriptors = Object.getOwnPropertyDescriptors(value) as Record<
      string,
      PropertyDescriptor
    >;
    const lengthDescriptor = descriptors["length"];
    if (
      lengthDescriptor === undefined ||
      !("value" in lengthDescriptor) ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0
    ) {
      return undefined;
    }
    const length = lengthDescriptor.value as number;
    const expectedKeys = ["length", ...Array.from({ length }, (_, index) => String(index))];
    if (
      Reflect.ownKeys(descriptors).some((key) => typeof key !== "string") ||
      !sameKeys(descriptors, expectedKeys)
    )
      return undefined;
    const snapshot: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = descriptors[String(index)];
      if (descriptor === undefined || !("value" in descriptor)) return undefined;
      snapshot.push(descriptor.value);
    }
    return Object.freeze(snapshot);
  } catch {
    return undefined;
  }
}

function resourcePostureSnapshot(value: unknown): ResourcePosture | undefined {
  const snapshot = ownDataSnapshot(value, RESOURCE_KEYS);
  if (snapshot === undefined) return undefined;
  return Object.freeze({
    fuel: snapshot.fuel,
    allocation: snapshot.allocation,
    deadlineMs: snapshot.deadlineMs,
    nfMetering: snapshot.nfMetering,
    externalMetering: snapshot.externalMetering,
  }) as ResourcePosture;
}

function validateProfile(
  value: unknown,
  diagnostics: NfDiagnostic[],
): NfExecutionProfile | undefined {
  const snapshot = ownDataSnapshot(value, PROFILE_KEYS);
  if (snapshot === undefined) {
    diagnostics.push(profileDescriptorDiagnostic());
    return undefined;
  }
  const activationResources = resourcePostureSnapshot(snapshot.activationResources);
  const invocationResources = resourcePostureSnapshot(snapshot.invocationResources);
  const profile = Object.freeze({
    id: snapshot.id,
    interpreterAbi: snapshot.interpreterAbi,
    workerEnvironmentAbi: snapshot.workerEnvironmentAbi,
    externalCallAbi: snapshot.externalCallAbi,
    projection: snapshot.projection,
    interpreterAmbientAuthority: snapshot.interpreterAmbientAuthority,
    externalTargetTrust: snapshot.externalTargetTrust,
    capabilityPolicyId: snapshot.capabilityPolicyId,
    activationResources,
    invocationResources,
  }) as NfExecutionProfile;
  if (
    profile.id !== "bounded-nf/server-v1" ||
    profile.projection !== "server" ||
    profile.interpreterAmbientAuthority !== "none"
  ) {
    diagnostics.push(qualificationDiagnostic("unsupported-profile"));
  }
  if (
    profile.interpreterAbi !== "interpreter/1" ||
    profile.workerEnvironmentAbi !== "worker-environment/1" ||
    profile.externalCallAbi !== "linked-call/1" ||
    profile.externalTargetTrust !== "permissive-server-module" ||
    typeof profile.capabilityPolicyId !== "string" ||
    profile.capabilityPolicyId.length === 0 ||
    activationResources === undefined ||
    invocationResources === undefined ||
    !Number.isSafeInteger(activationResources.fuel) ||
    activationResources.fuel < 0 ||
    !Number.isSafeInteger(activationResources.allocation) ||
    activationResources.allocation < 0 ||
    !Number.isSafeInteger(activationResources.deadlineMs) ||
    activationResources.deadlineMs < 0 ||
    activationResources.nfMetering !== "deterministic" ||
    activationResources.externalMetering !== "worker-ops-ceilings-only" ||
    !Number.isSafeInteger(invocationResources.fuel) ||
    invocationResources.fuel < 0 ||
    !Number.isSafeInteger(invocationResources.allocation) ||
    invocationResources.allocation < 0 ||
    !Number.isSafeInteger(invocationResources.deadlineMs) ||
    invocationResources.deadlineMs < 0 ||
    invocationResources.nfMetering !== "deterministic" ||
    invocationResources.externalMetering !== "worker-ops-ceilings-only"
  ) {
    diagnostics.push(profileDescriptorDiagnostic());
  }
  return profile;
}

type NodeVisit = (node: NormNode) => void;

/** Runtime analysis: `node` and every node below it outside a type edge, pre-order. */
function walkNode(node: NormNode, visit: NodeVisit): void {
  visit(node);
  forEachRuntimeChild(node, walkRuntimeChild, visit);
}

const walkRuntimeChild = (child: NormNode, _index: number, visit: NodeVisit): void =>
  walkNode(child, visit);

/**
 * Structural: `node` and every node below it, type-edge subtrees included, pre-order. Kind
 * posture is a fact about every node of the record: generic declarations refuse at their
 * type-edge `TypeParams`/`TypeParam` nodes. A type node's subtree is one annotation: the
 * type parameters of a signature inside it (`<T>(value: T) => T`) declare nothing.
 */
function walkEveryNode(node: NormNode, visit: NodeVisit): void {
  visit(node);
  if (TYPE_KINDS.has(node.kind)) return;
  forEachChild(node, walkEveryChild, visit);
}

const walkEveryChild = (child: NormNode, _index: number, visit: NodeVisit): void =>
  walkEveryNode(child, visit);

const collectBindingChild = (child: NormNode, _index: number, names: Set<string>): void =>
  collectBindingNames(child, names);

/**
 * Names a binding pattern binds. A default value (`{ a = b }`, `[a = b]`) is an expression the
 * pattern reads, so only a pattern's targets are searched.
 */
function collectBindingNames(node: NormNode, names: Set<string>): void {
  if (Ident.is(node)) {
    names.add(Ident.name(node));
    return;
  }
  if (Param.is(node)) {
    names.add(Param.name(node));
    return;
  }
  if (PatternParam.is(node)) {
    collectBindingNames(PatternParam.pattern(node), names);
    return;
  }
  if (PatternProp.is(node)) {
    collectBindingNames(PatternProp.target(node), names);
    return;
  }
  if (PatternDefault.is(node)) {
    collectBindingNames(PatternDefault.target(node), names);
    return;
  }
  if (
    node.kind === "ArrayPattern" ||
    node.kind === "ObjectPattern" ||
    node.kind === "RestElement"
  ) {
    forEachRuntimeChild(node, collectBindingChild, names);
  }
}

/** A string literal's value, if `node` is one. */
function stringLiteralValue(node: NormNode | undefined): string | undefined {
  return node !== undefined && StrLit.is(node) ? StrLit.value(node) : undefined;
}

function receiverRootName(node: NormNode | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (Ident.is(node)) return Ident.name(node);
  if (Member.is(node)) return receiverRootName(Member.object(node));
  if (Index.is(node)) return receiverRootName(Index.object(node));
  if (
    OptionalChain.is(node) &&
    OptionalChain.segments(node).every(
      (segment) => ChainMember.is(segment) || ChainIndex.is(segment),
    )
  ) {
    return receiverRootName(OptionalChain.base(node));
  }
  return undefined;
}

function staticMemberName(node: NormNode | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (Member.is(node)) return Member.name(node);
  if (Index.is(node)) return stringLiteralValue(Index.index(node));
  if (!OptionalChain.is(node)) return undefined;

  let memberName: string | undefined;
  for (const segment of OptionalChain.segments(node)) {
    if (ChainMember.is(segment)) {
      memberName = ChainMember.name(segment);
    } else if (ChainIndex.is(segment)) {
      memberName = stringLiteralValue(ChainIndex.index(segment));
    } else if (ChainCall.is(segment)) {
      memberName = undefined;
    }
  }
  return memberName;
}

interface OptionalChainInvocationSite {
  readonly call: NormNode;
  readonly direct: boolean;
  readonly memberName?: string;
  readonly root?: NormNode;
}

/**
 * Visits calls in one flattened optional chain while retaining only the
 * prefix facts needed by qualification. A call result starts a new value, so
 * later segments must not inherit the pre-call receiver root.
 */
function optionalChainInvocationSites(node: NormNode): readonly OptionalChainInvocationSite[] {
  if (!OptionalChain.is(node)) return [];
  const sites: OptionalChainInvocationSite[] = [];
  let root: NormNode | undefined = OptionalChain.base(node);
  let hasMemberPrefix = false;
  let memberName: string | undefined;
  for (const segment of OptionalChain.segments(node)) {
    if (ChainMember.is(segment)) {
      hasMemberPrefix = true;
      memberName = ChainMember.name(segment);
      continue;
    }
    if (ChainIndex.is(segment)) {
      hasMemberPrefix = true;
      memberName = stringLiteralValue(ChainIndex.index(segment));
      continue;
    }
    if (!ChainCall.is(segment)) continue;
    const invokedMemberName = hasMemberPrefix ? memberName : staticMemberName(root);
    sites.push({
      call: segment,
      direct: !hasMemberPrefix,
      ...(invokedMemberName === undefined ? {} : { memberName: invokedMemberName }),
      ...(root === undefined ? {} : { root }),
    });
    root = undefined;
    hasMemberPrefix = false;
    memberName = undefined;
  }
  return sites;
}

function validateFunctionInputMutation(
  root: NormNode,
  modulePath: string,
  diagnostics: NfDiagnostic[],
): void {
  if (!FunctionLike.is(root)) return;
  const inputNames = new Set<string>();
  for (const param of callParams(FunctionLike.params(root))) collectBindingNames(param, inputNames);
  if (inputNames.size === 0) return;

  walkLexicalScopes(root, (node, _bound, _top, _ancestors, boundBelowRoot) => {
    if (node.kind === "OptionalChain") {
      for (const site of optionalChainInvocationSites(node)) {
        if (
          site.memberName === undefined ||
          !MUTATING_METHODS.has(site.memberName) ||
          !inputNames.has(receiverRootName(site.root) ?? "") ||
          boundBelowRoot(receiverRootName(site.root) ?? "")
        ) {
          continue;
        }
        diagnostics.push(
          qualificationDiagnostic(
            "unsupported-construct",
            modulePath,
            receiverRootName(site.root),
            {
              kind: "frozen-input-mutation",
              nodeId: site.call.id,
            },
          ),
        );
      }
      return;
    }
    const assignmentTarget = Assign.is(node)
      ? Assign.target(node)
      : Update.is(node)
        ? Update.target(node)
        : undefined;
    const callee = Call.is(node) ? Call.callee(node) : undefined;
    const mutatingCallReceiver = MUTATING_METHODS.has(staticMemberName(callee) ?? "")
      ? callee
      : undefined;
    // Each member write of the target or of a destructuring pattern's leaves.
    const receivers =
      assignmentTarget === undefined
        ? [mutatingCallReceiver]
        : assignmentWrites(assignmentTarget).filter(
            (write) => write.kind === "Member" || write.kind === "Index",
          );
    const rootName = receivers
      .map((receiver) => receiverRootName(receiver))
      .find((root) => root !== undefined && inputNames.has(root) && !boundBelowRoot(root));
    if (rootName === undefined) return;
    diagnostics.push(
      qualificationDiagnostic("unsupported-construct", modulePath, rootName, {
        kind: "frozen-input-mutation",
        nodeId: node.id,
      }),
    );
  });
}

type PromiseContinuationMember = "then" | "catch" | "finally";

function promiseContinuationMember(
  node: NormNode | undefined,
): PromiseContinuationMember | undefined {
  const memberName = staticMemberName(node);
  switch (memberName) {
    case "then":
    case "catch":
    case "finally":
      return memberName;
    default:
      return undefined;
  }
}

function promiseContinuationCallsOf(
  modulePath: string,
  body: readonly NormNode[],
  diagnostics: NfDiagnostic[],
): void {
  for (const root of body)
    walkNode(root, (node) => {
      if (node.kind === "OptionalChain") {
        for (const site of optionalChainInvocationSites(node)) {
          const member = site.memberName;
          if (member !== "then" && member !== "catch" && member !== "finally") continue;
          diagnostics.push(
            qualificationDiagnostic("unsupported-construct", modulePath, undefined, {
              kind: "promise-continuation",
              member,
              nodeId: site.call.id,
            }),
          );
        }
        return;
      }
      // Split kind: CollectionDecl fails `Call.is` (it has no callee, so it is never a promise member).
      if (Call.is(node)) {
        const member = promiseContinuationMember(Call.callee(node));
        if (member !== undefined) {
          diagnostics.push(
            qualificationDiagnostic("unsupported-construct", modulePath, undefined, {
              kind: "promise-continuation",
              member,
              nodeId: node.id,
            }),
          );
        }
      }
    });
}

function kindsAndInputMutationOf(
  modulePath: string,
  body: readonly NormNode[],
  diagnostics: NfDiagnostic[],
): void {
  for (const root of body) {
    // Structural (`walkEveryNode`): kind posture covers type-edge nodes too.
    walkEveryNode(root, (node) => {
      const compiledOnlyFlavor = FuncDecl.is(node)
        ? FuncDecl.serverTier(node)
          ? undefined
          : FuncDecl.flavor(node)
        : Arrow.is(node) && Arrow.async(node)
          ? ASYNC_ATOM
          : FunctionExpr.is(node) && FunctionExpr.flavor(node) !== "ordinary"
            ? FunctionExpr.flavor(node)
            : ForOf.is(node) && ForOf.await(node)
              ? FOR_AWAIT_ATOM
              : undefined;
      if (compiledOnlyFlavor !== undefined) {
        diagnostics.push(
          qualificationDiagnostic("unsupported-construct", modulePath, undefined, {
            kind: node.kind,
            flavor: compiledOnlyFlavor,
            nodeId: node.id,
          }),
        );
      }
      if (
        BOUNDED_NF_SERVER_V1_KIND_POSTURE[node.kind] === "unsupported-construct" ||
        (chainNonNullAssertionCount(node) ?? 0) > 0 ||
        MethodProp.is(node) ||
        ComputedMethodProp.is(node)
      ) {
        diagnostics.push(
          qualificationDiagnostic("unsupported-construct", modulePath, undefined, {
            kind: MethodProp.is(node) || ComputedMethodProp.is(node) ? "object-method" : node.kind,
            nodeId: node.id,
            ...(RELAXED_PROFILE_KINDS.has(node.kind) ? { directive: "use relaxed" } : {}),
          }),
        );
      }
      if (
        (node === root || (VarDecl.is(root) && node === VarDecl.init(root))) &&
        FunctionLike.is(node)
      ) {
        validateFunctionInputMutation(node, modulePath, diagnostics);
      }
    });
  }
}

const NO_NAMES: ReadonlySet<string> = Object.freeze(new Set<string>());

/**
 * One module as the module-local checks read it, from one unit alone (`unitModuleView`), with
 * exactly the rows the assembled view places for it.
 */
interface ModuleQualificationView {
  readonly path: string;
  /** The statements the partition keeps (the view's module body). */
  readonly body: readonly NormNode[];
  readonly exports: NfRecordView["modules"][number]["exports"];
  /** The complete module NF and its carried imports (the view's project file). */
  readonly file: NfRecordView["project"]["files"][number] | undefined;
  readonly projection: "client" | "server";
  /** Local names the module's link bindings bind. */
  readonly bound: ReadonlySet<string>;
  /** Local names the module's cross-host links bind. */
  readonly crossHost: ReadonlySet<string>;
  /** The partition's owned rows of this module. */
  readonly owned: readonly {
    readonly localName: string;
    readonly nodeId: string;
    readonly cellKind: string;
  }[];
  /** The partition's owned-module id of this path, if it owns it. */
  readonly ownedModuleId: string | undefined;
  readonly declarationGrain: boolean;
}

/** One unit's module view, exactly as `assembleNfRecordView` would place it; undefined if malformed. */
function unitModuleView(unit: NfUnitV1, node: NormNode): ModuleQualificationView | undefined {
  const statements = moduleStatements(node);
  const body = unit.body.map((index) => statements[index]);
  if (body.some((statement) => statement === undefined)) return undefined;
  const declarationGrain = unit.linkingAbi === DECLARATION_GRAIN_ABI;
  return Object.freeze({
    path: unit.path,
    body: body as NormNode[],
    exports: unit.exports,
    file: { path: unit.path, module: node, imports: unit.imports },
    projection: unit.projection,
    bound: new Set(unit.bindings.map((binding) => binding.local)),
    crossHost: declarationGrain ? new Set(unit.crossHost.map((row) => row.localName)) : NO_NAMES,
    owned: unit.owned,
    ownedModuleId: unit.moduleId,
    declarationGrain,
  });
}

/**
 * Each entry targets an owned declaration of its module that the module exports (a program
 * cross-host entry may target an unexported `"use server"` function). The view's module and
 * owned-module rosters cannot overlap or leave a gap: assembly refuses a roster out of path order,
 * and each module's owned rows are its own unit's.
 */
function validateEntryTargets(
  view: NfRecordView,
  pieces: ReadonlyMap<string, NfViewUnitPieces>,
  diagnostics: NfDiagnostic[],
): void {
  const declarationGrain = view.abi === DECLARATION_GRAIN_ABI;
  for (const entry of view.entries) {
    const { modulePath, localName } = entry.target;
    const target = pieces.get(modulePath);
    const exported =
      target?.module.exports.some(
        (row) => row.exportName === localName && row.localName === localName,
      ) ?? false;
    if (
      target?.owned.some((row) => row.localName === localName) !== true ||
      (!exported && !declarationGrain)
    ) {
      diagnostics.push(
        qualificationDiagnostic("invalid-entry", modulePath, localName, { entry: entry.entryId }),
      );
    }
  }
}

/**
 * One module's ownership: its body is exactly the partition's statements of its NF (the program
 * linking ABI keeps the partition's own statements in source order; the application ABI the complete
 * body), every owned row names a body declaration of its cell kind, and every body declaration is
 * owned.
 */
function moduleOwnershipOf(view: ModuleQualificationView, diagnostics: NfDiagnostic[]): void {
  const ownedNames = new Set(view.owned.map((row) => row.localName));
  const expectedBody =
    view.file === undefined
      ? undefined
      : partitionStatements(
          view.file,
          view.projection,
          (_modulePath, localName) => ownedNames.has(localName),
          view.declarationGrain,
          // Which statements that declare nothing the server runs reads other modules' ownership
          // (`nfServerRunsStatement`); the issuer selected them, and the body carries its choice.
          (statement) => view.body.includes(statement),
        );
  const completeBody =
    expectedBody !== undefined &&
    view.body.length === expectedBody.length &&
    view.body.every((node, index) => node === expectedBody[index]);
  if (view.ownedModuleId !== view.file?.module.id || !completeBody) {
    diagnostics.push(
      qualificationDiagnostic("mixed-module-ownership", view.path, undefined, {
        binding: view.path,
      }),
    );
  }
  const seen = new Set<string>();
  for (const row of view.owned) {
    if (seen.has(row.localName)) {
      diagnostics.push(
        qualificationDiagnostic("ownership-overlap", view.path, row.localName, {
          binding: row.localName,
        }),
      );
    }
    seen.add(row.localName);
    const declaration = view.body.find(
      (node) => node.id === row.nodeId && declarationLocalNames(node).includes(row.localName),
    );
    const expectedCellKind = declaration?.kind === "VarDecl" ? "state" : "definition";
    if (declaration === undefined || row.cellKind !== expectedCellKind) {
      diagnostics.push(
        qualificationDiagnostic("ownership-gap", view.path, row.localName, {
          binding: row.localName,
        }),
      );
    }
  }
  for (const declaration of view.body) {
    for (const localName of declarationLocalNames(declaration)) {
      if (!seen.has(localName)) {
        diagnostics.push(
          qualificationDiagnostic("ownership-gap", view.path, localName, {
            binding: localName,
          }),
        );
      }
    }
  }
}

function hasDirectedCycle(adjacency: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (node: string): boolean => {
    if (visiting.has(node)) return true;
    if (visited.has(node)) return false;
    visiting.add(node);
    for (const next of adjacency.get(node) ?? []) {
      if (visit(next)) return true;
    }
    visiting.delete(node);
    visited.add(node);
    return false;
  };
  for (const node of adjacency.keys()) {
    if (visit(node)) return true;
  }
  return false;
}

/**
 * Whether the record's partition dependency edges form a cycle: a record update checks a changed
 * edge table only for missing edges. A module cycle is refused when the record's initialization
 * order is derived (`nfInitializationOrder`, over each unit's dependencies, which include every
 * module whose cell it binds), so composition does not check it again.
 */
function partitionCycle(edges: NfRecordV1["partitionDependencyEdges"]): boolean {
  const adjacency = new Map<string, Set<string>>();
  for (const edge of edges) {
    const targets = adjacency.get(edge.fromPartitionId) ?? new Set<string>();
    targets.add(edge.toPartitionId);
    adjacency.set(edge.fromPartitionId, targets);
  }
  return hasDirectedCycle(adjacency);
}

/** Every entry is an exact call. */
function validateEntryAbis(view: NfRecordView, diagnostics: NfDiagnostic[]): void {
  for (const entry of view.entries) {
    if (entry.callAbi !== "linked-call/1") {
      diagnostics.push(
        profileDescriptorDiagnostic(entry.target.modulePath, entry.target.localName, {
          entry: entry.entryId,
        }),
      );
    }
  }
}

type InitializerValue =
  | {
      readonly kind: "callable";
      readonly targets: readonly InitializerCallable[];
      readonly ambiguous: boolean;
    }
  | {
      readonly kind: "literal";
      readonly value: boolean | number | string | null | undefined;
    }
  | { readonly kind: "cross-host"; readonly localName: string }
  | {
      readonly kind: "unknown";
      /**
       * `untracked`: a member of a value this lattice does not track (an authored array, record
       * or class instance). Every authored callable that can be in one was handed to the host
       * (`handToHost`) as it entered, so calling the member is a host call.
       */
      readonly origin: "ambient" | "ambiguous" | "untracked";
      /** Ambiguous because a callable handed to the host may write the binding read. */
      readonly hostWrite?: InitializerHostWrite;
    };

/** Where a host-held callable that may write a binding reached the host (repair params). */
interface InitializerHostWrite {
  /** The binding the callable may write. */
  readonly hostWrittenBinding: string;
  /** The callable value handed to the host: its module and node. */
  readonly hostCallbackModulePath: string;
  readonly hostCallbackNodeId: NormNode["id"];
}

interface InitializerCallable {
  readonly key: string;
  readonly modulePath: string;
  readonly node: NormNode;
  readonly closure: InitializerScope;
  /** A class: the heritage value its declaration read (undefined without heritage). */
  readonly heritage?: InitializerValue;
}

interface InitializerScope {
  readonly id: number;
  /** The module whose initialization step created it (its own path for a module scope). */
  readonly owner: string;
  readonly parent?: InitializerScope;
  readonly values: Map<string, InitializerValue>;
}

type InitializerCompletion =
  | { readonly kind: "return" | "throw"; readonly value: InitializerValue }
  | { readonly kind: "break" | "continue" };

const INITIALIZER_AMBIENT_VALUE: InitializerValue = Object.freeze({
  kind: "unknown",
  origin: "ambient",
});
/**
 * Stands for a spread argument and every argument after it: their count and positions are
 * unknown, so each parameter from that position on binds ambiguously.
 */
const INITIALIZER_SPREAD_ARGUMENTS: InitializerValue = Object.freeze({
  kind: "unknown",
  origin: "ambiguous",
});
const INITIALIZER_AMBIGUOUS_VALUE: InitializerValue = Object.freeze({
  kind: "unknown",
  origin: "ambiguous",
});
const INITIALIZER_UNTRACKED_MEMBER: InitializerValue = Object.freeze({
  kind: "unknown",
  origin: "untracked",
});
const INITIALIZER_UNDEFINED_VALUE: InitializerValue = Object.freeze({
  kind: "literal",
  value: undefined,
});
/** Forms that cannot throw when evaluated, provided their runtime children cannot either. */
const NON_THROWING_KINDS: ReadonlySet<string> = new Set([
  "Block",
  "ExprStmt",
  "Ident",
  "NumLit",
  "StrLit",
  "BoolLit",
  "NullLit",
  "If",
  "Logical",
  "Cond",
  "ArrayLit",
  "ObjectLit",
  "Prop",
  "Break",
  "Continue",
  "Return",
  "Missing",
]);
/** Function literals: creating one runs nothing in it. */
const CLOSURE_LITERAL_KINDS: ReadonlySet<string> = new Set(["Arrow", "FunctionExpr"]);

/**
 * Whether running `node` may throw: anything but plain reads, literals, closures, control flow
 * and assignments of those to a binding. A `try` block that cannot throw never runs its catch.
 */
function mayThrow(node: NormNode): boolean {
  if (CLOSURE_LITERAL_KINDS.has(node.kind)) return false;
  if (Assign.is(node)) {
    if (!Ident.is(Assign.target(node))) return true;
  } else if (VarDecl.is(node)) {
    if (!Ident.is(VarDecl.target(node))) return true;
  } else if (!NON_THROWING_KINDS.has(node.kind)) return true;
  return someRuntimeChild(node, childMayThrow);
}

function childMayThrow(child: NormNode | undefined): boolean {
  return child !== undefined && mayThrow(child);
}

/** Statements whose `break` ends themselves, and bodies that do not run where written. */
const BREAK_SCOPE_KINDS: ReadonlySet<string> = new Set([
  "While",
  "For",
  "ForOf",
  "SwitchStmt",
  "Arrow",
  "FunctionExpr",
  "FuncDecl",
  "ClassDecl",
]);

/** Whether `node` holds a `break` of the loop whose body it is. */
function containsLoopBreak(node: NormNode): boolean {
  if (node.kind === "Break") return true;
  return someChild(node, childContainsLoopBreak);
}

function childContainsLoopBreak(child: NormNode | undefined): boolean {
  return child !== undefined && !BREAK_SCOPE_KINDS.has(child.kind) && containsLoopBreak(child);
}

/**
 * A path that does not fall through and whose exits were recorded at their frames
 * (`recordCompletion`): it completes as a `throw` does, so nothing joins it again.
 */
const INITIALIZER_ENDED_PATH: InitializerCompletion = Object.freeze({
  kind: "throw",
  value: INITIALIZER_AMBIGUOUS_VALUE,
});
/** A binding mark: a callable the host holds may write the binding. */
const HOST_WRITES = 1;
/** A binding mark: a callable the host holds may read (and call) the binding's value. */
const HOST_READS = 2;

interface InitializerFlags {
  /** A component tag reads its root binding, exactly like an Ident. */
  readonly componentTagReads: boolean;
  /** Cross-host locals: unavailable during initialization (no dispatch before activation). */
  readonly crossHostLocals: ReadonlySet<string>;
}

/** One module's initialization step as its last evaluation ran it. */
interface InitializerStepTrace {
  /** Other modules whose scopes the step read or changed, or whose code it evaluated. */
  readonly reads: ReadonlySet<string>;
  readonly diagnostics: readonly NfDiagnostic[];
  /**
   * The binding marks the step made (`handToHost`), including those of callables an earlier step
   * also handed over: a warm run replays a retained step's, whatever the earlier steps now do.
   */
  readonly hostMarks: readonly InitializerHostMarkRow[];
}

/** One binding mark a step made: `HOST_WRITES` and/or `HOST_READS`. */
interface InitializerHostMarkRow {
  readonly scope: InitializerScope;
  readonly localName: string;
  readonly flags: number;
  readonly write?: InitializerHostWrite;
}

/**
 * A retained initializer evaluation: every module's scope after its step and every step's trace.
 * Nothing mutates it after its run: a warm run creates fresh scopes for the steps it re-runs and
 * only reads the retained ones. Its maps are persistent (`withChanges`), so a warm run that re-runs
 * a few steps changes a few keys.
 */
interface InitializerEvaluationState {
  readonly scopes: ReadonlyMap<string, InitializerScope>;
  readonly steps: ReadonlyMap<string, InitializerStepTrace>;
  readonly nextScopeId: number;
  /**
   * A step changed a scope another module's step created. Such a scope's retained value then
   * depends on where in the order a reader runs, so a warm run evaluates the whole program.
   */
  readonly crossModuleWrites: boolean;
  /** Each module's readers: the steps whose trace reads it (`InitializerStepTrace.reads`). */
  readonly readers: ReadonlyMap<string, readonly string[]>;
  /** The host marks of the steps that made any: a warm run replays only these retained steps. */
  readonly marked: ReadonlyMap<string, readonly InitializerHostMarkRow[]>;
  /** The diagnostics of the steps that have any. */
  readonly refused: ReadonlyMap<string, readonly NfDiagnostic[]>;
}

/** A record's evaluation order: each module's first `evaluate` step (`record.initialization`). */
interface InitializerPositions {
  readonly order: readonly string[];
  readonly position: ReadonlyMap<string, number>;
}

/** Positions by frozen `record.initialization` array: a pure function of it. */
const initializerPositionsByOrder = new WeakMap<readonly string[], InitializerPositions>();

/** The positions of an initialization order whose paths are distinct. */
function initializerPositionsOf(initialization: readonly string[]): InitializerPositions {
  const known = initializerPositionsByOrder.get(initialization);
  if (known !== undefined) return known;
  const positions = Object.freeze({
    order: initialization,
    position: new Map(initialization.map((path, index) => [path, index])),
  });
  if (Object.isFrozen(initialization)) initializerPositionsByOrder.set(initialization, positions);
  return positions;
}

/** Bindings by local name, per frozen per-unit bindings array of an assembled view. */
const bindingsByLocal = new WeakMap<
  readonly LinkedBinding[],
  ReadonlyMap<string, readonly LinkedBinding[]>
>();

/** The bindings `localName` names in a module, from the module's own view rows. */
function moduleBindingsNamed(
  pieces: NfViewUnitPieces | undefined,
  localName: string,
): readonly LinkedBinding[] {
  if (pieces === undefined) return [];
  let index = bindingsByLocal.get(pieces.bindings);
  if (index === undefined) {
    const built = new Map<string, LinkedBinding[]>();
    for (const binding of pieces.bindings) {
      const rows = built.get(binding.from.localName);
      if (rows === undefined) built.set(binding.from.localName, [binding]);
      else rows.push(binding);
    }
    bindingsByLocal.set(pieces.bindings, (index = built));
  }
  return index.get(localName) ?? [];
}

/** Why a warm run evaluated the whole program instead (reported, never hidden). */
type InitializerWholeProgramReason = "cross-module-write" | "read-ahead";

interface InitializerEvaluation {
  readonly state: InitializerEvaluationState;
  readonly diagnostics: readonly NfDiagnostic[];
  /** Module paths whose step ran, in evaluation order. */
  readonly evaluated: readonly string[];
  readonly mode: "cold" | "incremental" | "whole-program";
  readonly reason?: InitializerWholeProgramReason;
}

/** A warm run met a retained scope it would have to change or read before its step: start over. */
class InitializerWholeProgram {
  constructor(readonly reason: InitializerWholeProgramReason) {}
}

/** Rounds a module-initialization loop's state may take to settle (`settleLoop`). */
const MAX_LOOP_ROUNDS = 64;

/** Whether two scope states hold the same values in the same scopes. */
function sameScopeState(
  left: ReadonlyMap<unknown, ReadonlyMap<string, InitializerValue>>,
  right: ReadonlyMap<unknown, ReadonlyMap<string, InitializerValue>>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [scope, values] of left) {
    const other = right.get(scope);
    if (other === undefined || other.size !== values.size) return false;
    for (const [name, value] of values) {
      const before = other.get(name);
      if (before === undefined || !sameInitializerValue(before, value)) return false;
    }
  }
  return true;
}

function sameInitializerValue(left: InitializerValue, right: InitializerValue): boolean {
  if (left === right) return true;
  switch (left.kind) {
    case "literal":
      return right.kind === "literal" && Object.is(left.value, right.value);
    case "cross-host":
      return right.kind === "cross-host" && left.localName === right.localName;
    case "unknown":
      return right.kind === "unknown" && left.origin === right.origin;
    case "callable": {
      if (
        right.kind !== "callable" ||
        left.ambiguous !== right.ambiguous ||
        left.targets.length !== right.targets.length
      )
        return false;
      const keys = new Set(right.targets.map((target) => target.key));
      return left.targets.every((target) => keys.has(target.key));
    }
  }
}

/** The binding a JSX `ref={name}` assigns: a structural ref wire or a `ref` attribute naming one. */
function jsxRefTarget(node: NormNode): string | undefined {
  if (RefWire.is(node)) return Ident.name(RefWire.target(node));
  if (Attr.is(node) && Attr.name(node) === "ref") {
    const value = Attr.value(node);
    if (Ident.is(value)) return Ident.name(value);
  }
  return undefined;
}

/** What a callable's body can touch when the host runs it unanalyzed (see `handToHost`). */
interface HostCallableFacts {
  /** Free names the body (nested functions included) reads, writes or uses as a component tag. */
  readonly references: readonly string[];
  /** The free names among them that an assignment or update targets. */
  readonly written: ReadonlySet<string>;
}
const hostCallableFactsCache = new WeakMap<NormNode, HostCallableFacts>();
function hostCallableFacts(node: NormNode): HostCallableFacts {
  const cached = hostCallableFactsCache.get(node);
  if (cached !== undefined) return cached;
  const free = new Set(collectDeclFreeReferences(node));
  const assigned = new Set<string>();
  const visit = (current: NormNode): void => {
    const target = Assign.is(current)
      ? Assign.target(current)
      : Update.is(current)
        ? Update.target(current)
        : undefined;
    for (const write of target === undefined ? [] : assignmentWrites(target)) {
      if (Ident.is(write)) assigned.add(Ident.name(write));
    }
    const ref = jsxRefTarget(current);
    if (ref !== undefined) {
      assigned.add(ref);
      // The free-reference walk skips a ref wire; a local of the same name only over-marks.
      free.add(ref);
    }
    // A component tag is a call the renderer makes; the free-reference walk does not list tags.
    if (Element.is(current) && isJsxComponentTag(Element.tag(current)))
      free.add(Element.tag(current).split(".")[0]!);
    forEachRuntimeChild(current, visit);
  };
  visit(node);
  const facts = Object.freeze({
    references: Object.freeze([...free]),
    written: new Set([...assigned].filter((name) => free.has(name))),
  });
  hostCallableFactsCache.set(node, facts);
  return facts;
}

/**
 * The module-initialization evaluator, cold or warm.
 *
 * Each step records which other modules it read or ran code of. A warm run re-evaluates the steps
 * of changed modules and, transitively, of every step that read a re-evaluated module; every other
 * step keeps its retained scope and diagnostics. Example: `b.ts` initializes `const x = f()` with
 * `f` imported from `a.ts`. Changing `f`'s body changes `a.ts`'s unit, so `a.ts` and `b.ts` re-run
 * and an unrelated `c.ts` keeps its trace. A warm run that would change a retained scope, or read
 * one before its step, evaluates the whole program instead and says so.
 */
function evaluateInitializers(
  view: NfRecordView,
  programFlags: InitializerFlags,
  positions: InitializerPositions,
  warm?: {
    readonly previous: InitializerEvaluationState;
    readonly changed: ReadonlySet<string>;
    /**
     * Every module outside `changed` is a module of `previous`'s record, and `changed` holds every
     * removed one: the modules without a retained step and the removed ones are not searched for.
     */
    readonly byChange: boolean;
  },
): InitializerEvaluation {
  const pieces = nfViewPiecesOf(view)!;
  if (warm === undefined)
    return {
      ...runInitializers(view, pieces, programFlags, positions, undefined, undefined, []),
      mode: "cold",
    };
  const { previous, changed } = warm;
  // The steps to run: the changed modules' and, transitively, every step that read a module
  // re-run, changed or removed (`previous.readers`).
  const visited = new Set(changed);
  const removed = warm.byChange
    ? [...changed].filter((path) => !pieces.has(path))
    : [...previous.scopes.keys()].filter((path) => !pieces.has(path));
  if (!warm.byChange) {
    for (const path of removed) visited.add(path);
    for (const path of pieces.keys())
      if (!previous.scopes.has(path) || !previous.steps.has(path)) visited.add(path);
  }
  const seeds = [...visited];
  const dirty = new Set<string>();
  for (let index = 0; index < seeds.length; index += 1) {
    const path = seeds[index]!;
    if (pieces.has(path)) dirty.add(path);
    for (const reader of previous.readers.get(path) ?? []) {
      if (visited.has(reader) || !pieces.has(reader)) continue;
      visited.add(reader);
      seeds.push(reader);
    }
  }
  const whole = (reason: InitializerWholeProgramReason): InitializerEvaluation => ({
    ...runInitializers(view, pieces, programFlags, positions, undefined, undefined, []),
    mode: "whole-program",
    reason,
  });
  if (dirty.size > 0 && previous.crossModuleWrites) return whole("cross-module-write");
  try {
    return {
      ...runInitializers(view, pieces, programFlags, positions, dirty, previous, removed),
      mode: "incremental",
    };
  } catch (error) {
    if (error instanceof InitializerWholeProgram) return whole(error.reason);
    throw error;
  }
}

/**
 * Every step in `dirty` (every step when undefined); retained steps come from `previous`, and only
 * those that made host marks are visited (their marks replayed where they ran). `removed`: the
 * modules of `previous` no longer in the view.
 */
function runInitializers(
  view: NfRecordView,
  pieces: ReadonlyMap<string, NfViewUnitPieces>,
  programFlags: InitializerFlags,
  positions: InitializerPositions,
  dirty: ReadonlySet<string> | undefined,
  previous: InitializerEvaluationState | undefined,
  removed: readonly string[],
): Omit<InitializerEvaluation, "mode" | "reason"> {
  const fresh = (modulePath: string): boolean => dirty === undefined || dirty.has(modulePath);
  /** The step being evaluated (a module path while hoisting too). */
  let currentStep = "";
  let reads = new Set<string>();
  let sink: NfDiagnostic[] = [];
  let crossModuleWrites = false;
  const { position } = positions;
  const componentTagReads = programFlags.componentTagReads;
  const crossHost = programFlags.crossHostLocals;
  const bindingsNamed = (modulePath: string, localName: string): readonly LinkedBinding[] =>
    moduleBindingsNamed(pieces.get(modulePath), localName);
  let nextScopeId = previous?.nextScopeId ?? 0;
  const newScope = (parent?: InitializerScope): InitializerScope => ({
    id: nextScopeId++,
    owner: currentStep,
    ...(parent === undefined ? {} : { parent }),
    values: new Map(),
  });
  let moduleScopes: ReadonlyMap<string, InitializerScope> = new Map();
  const activeCalls = new Set<string>();
  /**
   * The constructions in progress, innermost last: a `super(...)` call constructs the heritage
   * value, then initializes the deriving class's instance fields.
   */
  const constructions: { readonly base: InitializerValue; readonly fields: () => void }[] = [];

  // Another module's scope: record the read. A retained scope of a module that initializes after
  // this step holds its post-step values where a cold run would see only its hoisted ones.
  const noteRead = (scope: InitializerScope): void => {
    if (scope.owner === currentStep) return;
    reads.add(scope.owner);
    if (
      !fresh(scope.owner) &&
      (position.get(scope.owner) ?? -1) > (position.get(currentStep) ?? -1)
    ) {
      throw new InitializerWholeProgram("read-ahead");
    }
  };
  /** One binding's marks for this run: its flags, and the steps whose callables may write it. */
  interface HostMark {
    flags: number;
    readonly writers: Set<string>;
    write?: InitializerHostWrite;
  }
  // Bindings a callable handed to the host can reach (`handToHost`). The table belongs to this
  // run: a re-run step adds its marks as it runs, and a retained step's recorded marks are replayed
  // where it would have run. Marks never change a scope, so they are not cross-module writes.
  const hostMarks = new Map<InitializerScope, Map<string, HostMark>>();
  /** The marks the current step made, for its trace. */
  let stepMarks: InitializerHostMarkRow[] = [];
  /**
   * Callables the current step handed to the host, by key: each is walked once per step. Per
   * step, not per run, so each trace holds every mark its own hand-offs imply (the scan facts
   * are cached per node).
   */
  let hostHeld = new Set<string>();
  const applyHostMark = (row: InitializerHostMarkRow, step: string): void => {
    let marks = hostMarks.get(row.scope);
    if (marks === undefined) hostMarks.set(row.scope, (marks = new Map()));
    let mark = marks.get(row.localName);
    if (mark === undefined) marks.set(row.localName, (mark = { flags: 0, writers: new Set() }));
    mark.flags |= row.flags;
    if ((row.flags & HOST_WRITES) !== 0) {
      mark.writers.add(step);
      mark.write ??= row.write;
    }
  };
  /**
   * A read of a binding a host-held callable may write sees an ambiguous value, whatever was
   * stored since: the host may run the callable at any host call before this read. The read
   * depends on the steps that handed such callables over.
   */
  const hostReadValue = (
    scope: InitializerScope,
    localName: string,
    value: InitializerValue,
  ): InitializerValue => {
    const mark = hostMarks.get(scope)?.get(localName);
    if (mark === undefined || (mark.flags & HOST_WRITES) === 0) return value;
    for (const writer of mark.writers) if (writer !== currentStep) reads.add(writer);
    return mark.write === undefined
      ? INITIALIZER_AMBIGUOUS_VALUE
      : Object.freeze({ kind: "unknown", origin: "ambiguous", hostWrite: mark.write });
  };
  // Writes to another module's scope: a retained scope is never changed (an equal value is not a
  // change), so a warm run that would change one starts over as a whole-program run.
  const writeValue = (
    scope: InitializerScope,
    localName: string,
    value: InitializerValue,
  ): void => {
    if (scope.owner !== currentStep) {
      const before = scope.values.get(localName);
      const same = before !== undefined && sameInitializerValue(before, value);
      if (!fresh(scope.owner)) {
        if (!same) throw new InitializerWholeProgram("cross-module-write");
        return;
      }
      reads.add(scope.owner);
      if (!same) crossModuleWrites = true;
    }
    scope.values.set(localName, value);
    // A host-held callable reads this binding: a callable stored here may run at a host call too.
    if (((hostMarks.get(scope)?.get(localName)?.flags ?? 0) & HOST_READS) !== 0) handToHost(value);
  };
  const replaceValues = (
    scope: InitializerScope,
    values: ReadonlyMap<string, InitializerValue>,
  ): void => {
    if (scope.owner !== currentStep) {
      const same =
        scope.values.size === values.size &&
        [...values].every(([name, value]) => {
          const before = scope.values.get(name);
          return before !== undefined && sameInitializerValue(before, value);
        });
      if (!fresh(scope.owner)) {
        if (!same) throw new InitializerWholeProgram("cross-module-write");
        return;
      }
      reads.add(scope.owner);
      if (!same) crossModuleWrites = true;
    }
    scope.values.clear();
    for (const [name, value] of values) scope.values.set(name, value);
  };

  const scopeValue = (
    scope: InitializerScope,
    localName: string,
  ): { readonly found: boolean; readonly value: InitializerValue } => {
    for (
      let cursor: InitializerScope | undefined = scope;
      cursor !== undefined;
      cursor = cursor.parent
    ) {
      noteRead(cursor);
      const value = cursor.values.get(localName);
      if (value !== undefined)
        return { found: true, value: hostReadValue(cursor, localName, value) };
    }
    return { found: false, value: INITIALIZER_AMBIENT_VALUE };
  };
  const callable = (
    node: NormNode,
    modulePath: string,
    closure: InitializerScope,
    identity: string,
  ): InitializerValue => ({
    kind: "callable",
    targets: [{ key: identity, modulePath, node, closure }],
    ambiguous: false,
  });
  const mergeValues = (values: readonly InitializerValue[]): InitializerValue => {
    if (values.length === 0) return INITIALIZER_UNDEFINED_VALUE;
    if (
      values.every(
        (value) =>
          value.kind === "literal" &&
          Object.is(
            value.value,
            (values[0] as Extract<InitializerValue, { kind: "literal" }>).value,
          ),
      )
    )
      return values[0]!;
    if (values.every((value) => value.kind === "callable")) {
      const targets = new Map<string, InitializerCallable>();
      let ambiguous = false;
      for (const value of values) {
        if (value.kind !== "callable") continue;
        ambiguous ||= value.ambiguous;
        for (const target of value.targets) targets.set(target.key, target);
      }
      return {
        kind: "callable",
        targets: [...targets.values()],
        ambiguous: ambiguous || targets.size !== 1,
      };
    }
    if (values.every((value) => value.kind === "unknown" && value.origin === "ambient"))
      return INITIALIZER_AMBIENT_VALUE;
    // An ambiguous value no longer names its callables, yet may still reach the host.
    for (const value of values) handToHost(value);
    return INITIALIZER_AMBIGUOUS_VALUE;
  };
  const staticTruth = (value: InitializerValue): boolean | undefined => {
    if (value.kind !== "literal") return undefined;
    return Boolean(value.value);
  };
  const scopeState = (
    scope: InitializerScope,
  ): ReadonlyMap<InitializerScope, ReadonlyMap<string, InitializerValue>> => {
    const state = new Map<InitializerScope, ReadonlyMap<string, InitializerValue>>();
    for (
      let cursor: InitializerScope | undefined = scope;
      cursor !== undefined;
      cursor = cursor.parent
    ) {
      noteRead(cursor);
      state.set(cursor, new Map(cursor.values));
    }
    return state;
  };
  const restoreScopeState = (
    state: ReadonlyMap<InitializerScope, ReadonlyMap<string, InitializerValue>>,
  ): void => {
    for (const [scope, values] of state) replaceValues(scope, values);
  };
  const joinScopeStates = (
    left: ReadonlyMap<InitializerScope, ReadonlyMap<string, InitializerValue>>,
    right: ReadonlyMap<InitializerScope, ReadonlyMap<string, InitializerValue>>,
  ): void => {
    for (const [scope, leftValues] of left) {
      const rightValues = right.get(scope) ?? new Map<string, InitializerValue>();
      const names = new Set([...leftValues.keys(), ...rightValues.keys()]);
      const joined = new Map<string, InitializerValue>();
      for (const name of names) {
        joined.set(
          name,
          mergeValues([
            leftValues.get(name) ?? INITIALIZER_AMBIGUOUS_VALUE,
            rightValues.get(name) ?? INITIALIZER_AMBIGUOUS_VALUE,
          ]),
        );
      }
      replaceValues(scope, joined);
    }
  };
  /** `hostWrite`: the callee is ambiguous because a host-held callable may write it. */
  const unsupportedCall = (
    node: NormNode,
    modulePath: string,
    hostWrite?: InitializerHostWrite,
  ): void => {
    const callee = Call.is(node) ? Call.callee(node) : New.is(node) ? New.callee(node) : undefined;
    sink.push(
      qualificationDiagnostic(
        "unsupported-construct",
        modulePath,
        callee !== undefined && Ident.is(callee) ? Ident.name(callee) : undefined,
        { kind: "ambiguous-initializer-call", nodeId: node.id, ...hostWrite },
      ),
    );
  };
  const unsupportedControlFlow = (node: NormNode, modulePath: string, kind: string): void => {
    sink.push(
      qualificationDiagnostic("unsupported-construct", modulePath, undefined, {
        kind,
        nodeId: node.id,
      }),
    );
  };
  let evaluateNode: (
    node: NormNode,
    modulePath: string,
    scope: InitializerScope,
  ) => InitializerValue;
  let executeStatement: (
    node: NormNode,
    modulePath: string,
    scope: InitializerScope,
  ) => InitializerCompletion | undefined;
  type ScopeState = ReturnType<typeof scopeState>;
  /**
   * Where a completion one branch takes while the other falls through goes: a `return` to the
   * innermost callable, which joins its value and state with its other exits; a `break` or
   * `continue` to the innermost settled loop, whose iteration ends join it. A `switch` or a loop
   * with a proved trip count has no such join, so a `break` or `continue` that would reach one
   * first stays undecided.
   */
  type CompletionFrame =
    | {
        readonly kind: "callable";
        readonly returns: { readonly value: InitializerValue; readonly state: ScopeState }[];
      }
    | { readonly kind: "loop"; readonly settled: boolean; readonly ends: ScopeState[] }
    | { readonly kind: "switch" };
  const completionFrames: CompletionFrame[] = [];
  const PROVED_LOOP_FRAME: CompletionFrame = { kind: "loop", settled: false, ends: [] };
  const SWITCH_FRAME: CompletionFrame = { kind: "switch" };
  const withFrame = <T>(frame: CompletionFrame, run: () => T): T => {
    completionFrames.push(frame);
    try {
      return run();
    } finally {
      completionFrames.pop();
    }
  };
  /**
   * Records `completion`, taken by one path with `state`, at its frame; false when no frame
   * joins it. A `throw` path is dropped: it ends initialization, unless a `try` catches it, and
   * a catch block is analysed whenever the try block may throw.
   */
  const recordCompletion = (completion: InitializerCompletion, state: ScopeState): boolean => {
    if (completion.kind === "throw") return true;
    for (let index = completionFrames.length - 1; index >= 0; index -= 1) {
      const frame = completionFrames[index]!;
      if (completion.kind === "return") {
        if (frame.kind !== "callable") continue;
        frame.returns.push({ value: completion.value, state });
        return true;
      }
      if (frame.kind === "callable") return false;
      if (frame.kind === "switch") {
        if (completion.kind === "break") return false;
        continue;
      }
      if (!frame.settled) return false;
      frame.ends.push(state);
      return true;
    }
    return false;
  };
  /**
   * The value a binding with default `fallback` takes from `value`. The default runs when `value`
   * is `undefined`: a proved `undefined` runs it, a proved other value skips it, and an unproved
   * one joins both paths' state and value, as `??` does.
   */
  const withDefault = (
    value: InitializerValue,
    fallback: NormNode | undefined,
    modulePath: string,
    scope: InitializerScope,
  ): InitializerValue => {
    if (fallback === undefined) return value;
    if (value.kind === "literal" && value.value === undefined)
      return evaluateNode(fallback, modulePath, scope);
    if (value.kind === "literal" || value.kind === "callable") return value;
    const skippedState = scopeState(scope);
    const evaluated = evaluateNode(fallback, modulePath, scope);
    joinScopeStates(skippedState, scopeState(scope));
    return mergeValues([value, evaluated]);
  };
  /**
   * Binds the names `node` declares to `value`. A pattern reads its source as the equivalent
   * member read does (`memberValue`), once per pattern at each depth, so `const { f } = o` binds
   * what `o.f` reads; a rest element takes that member value too. A leaf with a default joins
   * that value with the default's (`withDefault`), evaluated where the leaf binds.
   */
  const bindNames = (
    node: NormNode | undefined,
    value: InitializerValue,
    scope: InitializerScope,
    modulePath: string,
  ): void => {
    if (node === undefined) return;
    if (Ident.is(node)) writeValue(scope, Ident.name(node), value);
    else if (Param.is(node)) writeValue(scope, Param.name(node), value);
    else if (PatternParam.is(node)) bindNames(PatternParam.pattern(node), value, scope, modulePath);
    else if (RestElement.is(node)) bindNames(RestElement.target(node), value, scope, modulePath);
    else if (ArrayPattern.is(node) || ObjectPattern.is(node)) {
      const member = memberValue(value);
      forEachRuntimeChild(node, (child) => {
        if (PatternProp.is(child) || PatternDefault.is(child)) {
          const fallback = PatternProp.is(child)
            ? PatternProp.default(child)
            : PatternDefault.default(child);
          const leaf = withDefault(member, fallback, modulePath, scope);
          bindNames(
            PatternProp.is(child) ? PatternProp.target(child) : PatternDefault.target(child),
            leaf,
            scope,
            modulePath,
          );
        } else bindNames(child, member, scope, modulePath);
      });
    }
  };
  const hoistDeclarations = (
    statements: readonly NormNode[],
    modulePath: string,
    scope: InitializerScope,
  ): void => {
    for (const declaration of statements) {
      const names = declarationLocalNames(declaration);
      for (const localName of names) {
        // Split kind: InlineServerFunction cannot reach here (declarations are statements).
        if (
          declaration.kind === "FuncDecl" ||
          declaration.kind === "InlineServerCallableDecl" ||
          declaration.kind === "ComponentDecl"
        ) {
          writeValue(
            scope,
            localName,
            callable(
              declaration,
              modulePath,
              scope,
              `declaration:${bindingKey(modulePath, localName)}:${scope.id}`,
            ),
          );
        } else if (!scope.values.has(localName)) {
          writeValue(scope, localName, INITIALIZER_AMBIGUOUS_VALUE);
        }
      }
    }
  };

  const readIdentifier = (
    modulePath: string,
    localName: string,
    scope: InitializerScope,
  ): InitializerValue => {
    const lexical = scopeValue(scope, localName);
    if (lexical.found) return lexical.value;
    const rows = bindingsNamed(modulePath, localName);
    if (rows.length === 0) {
      if (crossHost.has(bindingKey(modulePath, localName)))
        return { kind: "cross-host", localName };
      if (localName === "undefined") return INITIALIZER_UNDEFINED_VALUE;
      // A free name is a live host row (`Math`, `Date`, ...).
      return INITIALIZER_AMBIENT_VALUE;
    }
    const values: InitializerValue[] = [];
    for (const binding of rows) {
      // External and environment imports resolve during initialization: each module
      // initializes in an activation frame.
      if (binding.kind !== "internal-cell") {
        values.push(INITIALIZER_AMBIENT_VALUE);
        continue;
      }
      const targetScope = moduleScopes.get(binding.to.modulePath);
      if (targetScope === undefined) reads.add(binding.to.modulePath);
      else noteRead(targetScope);
      const target = targetScope?.values.get(binding.to.localName);
      values.push(
        target === undefined
          ? INITIALIZER_AMBIGUOUS_VALUE
          : hostReadValue(targetScope!, binding.to.localName, target),
      );
    }
    // One row keeps its value as read (a host-write provenance included).
    return values.length === 1 ? values[0]! : mergeValues(values);
  };

  /** The binding cells `localName` names from `scope` in `modulePath`: a lexical one, else import targets. */
  const bindingCells = (
    modulePath: string,
    localName: string,
    scope: InitializerScope,
  ): readonly (readonly [InitializerScope, string])[] => {
    for (
      let cursor: InitializerScope | undefined = scope;
      cursor !== undefined;
      cursor = cursor.parent
    ) {
      noteRead(cursor);
      if (cursor.values.has(localName)) return [[cursor, localName]];
    }
    const cells: (readonly [InitializerScope, string])[] = [];
    for (const binding of bindingsNamed(modulePath, localName)) {
      if (binding.kind !== "internal-cell") continue;
      const target = moduleScopes.get(binding.to.modulePath);
      if (target === undefined) {
        reads.add(binding.to.modulePath);
        continue;
      }
      noteRead(target);
      cells.push([target, binding.to.localName]);
    }
    return cells;
  };

  /** The `HOST_WRITES` marks the current step made in the previous run, by scope id and name. */
  let previousWriteMarks: ReadonlySet<string> = new Set();
  const addHostMark = (row: InitializerHostMarkRow): void => {
    // A retained step after this one that read the binding did not depend on this step unless
    // the mark existed before: a new mark on another module's retained scope reruns everything.
    if (
      (row.flags & HOST_WRITES) !== 0 &&
      row.scope.owner !== currentStep &&
      !fresh(row.scope.owner) &&
      !previousWriteMarks.has(`${row.scope.id}:${row.localName}`)
    )
      throw new InitializerWholeProgram("cross-module-write");
    stepMarks.push(row);
    applyHostMark(row, currentStep);
  };

  /**
   * A callable value reaches the host: as an argument of a host call, inside a value this lattice
   * does not track (an object, array, JSX attribute or merged value), as a rendered component, or
   * as an async function whose continuation runs later. The host may run it at any later host
   * call, any number of times, and the analysis does not execute it. Executing it here instead
   * would bind the state of this one point, while a host that keeps it (`registry.set(k, cb)`, an
   * effect) runs it later in another state.
   *
   * So this bounds what it can do instead. Its body and every callable it can reach (free names
   * whose value is callable, transitively; nested functions are part of the body) are read
   * syntactically once. Each free binding they assign is marked `HOST_WRITES`: from now on every
   * read of it is ambiguous (`hostReadValue`). Each free binding they read is marked `HOST_READS`,
   * so a callable stored there later is handed over too. Their modules join the step's reads. The
   * bodies are not checked for refusals: the host, not this initialization, runs them.
   */
  const handToHost = (value: InitializerValue): void => {
    if (value.kind !== "callable") return;
    const root = value.targets[0]!;
    const pending = [...value.targets];
    for (let target = pending.pop(); target !== undefined; target = pending.pop()) {
      if (hostHeld.has(target.key)) continue;
      hostHeld.add(target.key);
      if (target.modulePath !== currentStep) reads.add(target.modulePath);
      const facts = hostCallableFacts(target.node);
      for (const name of facts.references) {
        const written = facts.written.has(name);
        for (const [scope, localName] of bindingCells(target.modulePath, name, target.closure)) {
          addHostMark(
            written
              ? {
                  scope,
                  localName,
                  flags: HOST_WRITES | HOST_READS,
                  write: {
                    hostWrittenBinding: localName,
                    hostCallbackModulePath: root.modulePath,
                    hostCallbackNodeId: root.node.id,
                  },
                }
              : { scope, localName, flags: HOST_READS },
          );
          const current = scope.values.get(localName);
          if (current?.kind === "callable") pending.push(...current.targets);
        }
      }
    }
  };

  const executeBlock = (
    block: NormNode & { readonly kind: "Block" },
    modulePath: string,
    parent: InitializerScope,
  ): InitializerCompletion | undefined => {
    const scope = newScope(parent);
    const statements = Block.statements(block);
    hoistDeclarations(statements, modulePath, scope);
    for (const statement of statements) {
      const completion = executeStatement(statement, modulePath, scope);
      if (completion !== undefined) return completion;
    }
    return undefined;
  };

  /**
   * Calls `target`. An async body runs only up to its first `await` now; the rest runs after
   * this call returns, at a point the analysis does not order. The whole body is evaluated here
   * (its calls are checked), then the callable is handed to the host (`handToHost`), so every
   * binding it can write reads as ambiguous afterwards. Its result is a host promise.
   */
  const executeCallable = (
    target: InitializerCallable,
    arguments_: readonly InitializerValue[],
  ): InitializerValue => {
    // A generator call runs no body code: the host runs it at each `next`, with its arguments.
    if (isGeneratorFunctionNode(target.node)) {
      handArgumentsToHost(arguments_);
      handToHost({ kind: "callable", targets: [target], ambiguous: false });
      return INITIALIZER_UNTRACKED_MEMBER;
    }
    const value = executeCallableBody(target, arguments_);
    if (!isAsyncFunctionNode(target.node)) return value;
    handToHost({ kind: "callable", targets: [target], ambiguous: false });
    return INITIALIZER_AMBIENT_VALUE;
  };
  const executeCallableBody = (
    target: InitializerCallable,
    arguments_: readonly InitializerValue[],
  ): InitializerValue => {
    if (activeCalls.has(target.key)) {
      // Recursive calls can observe mutations made since the first entry. A
      // single active-call bit cannot compute that fixed point, so refuse the
      // initializer instead of silently reusing the pre-mutation summary.
      unsupportedControlFlow(target.node, target.modulePath, "recursive-initializer-call");
      return INITIALIZER_AMBIGUOUS_VALUE;
    }
    activeCalls.add(target.key);
    // The callee's code is its module's unit.
    if (target.modulePath !== currentStep) reads.add(target.modulePath);
    try {
      if (ClassDecl.is(target.node)) return constructClass(target, target.node, arguments_);
      const scope = newScope(target.closure);
      // Initializer callables are functions (`FunctionLike`), components or classes.
      const params = FunctionLike.is(target.node)
        ? callParams(FunctionLike.params(target.node))
        : undefined;
      if (params !== undefined) {
        for (const param of params) {
          const names = new Set<string>();
          collectBindingNames(param, names);
          for (const name of names) writeValue(scope, name, INITIALIZER_AMBIGUOUS_VALUE);
        }
        const spreadAt = arguments_.indexOf(INITIALIZER_SPREAD_ARGUMENTS);
        for (const [index, param] of params.entries()) {
          const fallback = Param.is(param)
            ? Param.default(param)
            : PatternParam.is(param)
              ? PatternParam.default(param)
              : undefined;
          if (spreadAt !== -1 && index >= spreadAt) {
            // An argument from the spread on is ambiguous; its default may or may not run. The
            // spread marker itself is never stored: a later call would read it as a spread.
            bindNames(
              param,
              withDefault(INITIALIZER_AMBIGUOUS_VALUE, fallback, target.modulePath, scope),
              scope,
              target.modulePath,
            );
            continue;
          }
          if (PatternParam.is(param) && RestElement.is(PatternParam.pattern(param))) {
            // A new array of the remaining arguments, as an array literal of them is.
            for (const argument of arguments_.slice(index)) handToHost(argument);
            bindNames(param, INITIALIZER_AMBIGUOUS_VALUE, scope, target.modulePath);
            continue;
          }
          bindNames(
            param,
            withDefault(
              arguments_[index] ?? INITIALIZER_UNDEFINED_VALUE,
              fallback,
              target.modulePath,
              scope,
            ),
            scope,
            target.modulePath,
          );
        }
      }
      const body: NormNode | undefined = ComponentDecl.is(target.node)
        ? ComponentDecl.body(target.node)
        : FunctionLike.is(target.node)
          ? FunctionLike.body(target.node)
          : undefined;
      if (body === undefined) return INITIALIZER_UNDEFINED_VALUE;
      if (!Block.is(body)) return evaluateNode(body, target.modulePath, scope);
      const frame: CompletionFrame & { readonly kind: "callable" } = {
        kind: "callable",
        returns: [],
      };
      const completion = withFrame(frame, () => executeBlock(body, target.modulePath, scope));
      // The call's result and state join every way it returns: early returns, then its end.
      const exits = frame.returns;
      if (completion === undefined)
        exits.push({ value: INITIALIZER_UNDEFINED_VALUE, state: scopeState(scope) });
      else if (completion.kind === "return")
        exits.push({ value: completion.value, state: scopeState(scope) });
      else if (completion.kind !== "throw") return INITIALIZER_AMBIGUOUS_VALUE;
      if (exits.length === 0) {
        unsupportedControlFlow(target.node, target.modulePath, "throwing-initializer-call");
        return INITIALIZER_AMBIGUOUS_VALUE;
      }
      restoreScopeState(exits[0]!.state);
      for (const exit of exits.slice(1)) joinScopeStates(scopeState(scope), exit.state);
      return mergeValues(exits.map((exit) => exit.value));
    } finally {
      activeCalls.delete(target.key);
    }
  };

  // A callee this analysis does not execute (a stdlib member or root, an ambient function) may
  // invoke a callable argument (`Array.from(xs, f)`, a `JSON.parse` reviver); `handToHost` bounds
  // what it can change. The runtime refuses a cross-host call during initialization.
  // FILE / COMMENT: the analysis does not see a cross-host read inside such a callback.
  const handArgumentsToHost = (arguments_: readonly InitializerValue[]): void => {
    for (const argument of arguments_) handToHost(argument);
  };
  const invokeValue = (
    value: InitializerValue,
    arguments_: readonly InitializerValue[],
    call: NormNode,
    modulePath: string,
  ): InitializerValue => {
    if (value.kind === "cross-host") {
      sink.push(
        qualificationDiagnostic("unsupported-external-binding", modulePath, value.localName, {
          binding: value.localName,
          kind: "cross-host",
          phase: "module-initialization",
          nodeId: call.id,
        }),
      );
      return INITIALIZER_AMBIGUOUS_VALUE;
    }
    if (value.kind === "unknown") {
      if (value.origin === "untracked") {
        handArgumentsToHost(arguments_);
        return INITIALIZER_AMBIGUOUS_VALUE;
      }
      if (value.origin === "ambiguous") {
        unsupportedCall(call, modulePath, value.hostWrite);
        return INITIALIZER_AMBIGUOUS_VALUE;
      }
      handArgumentsToHost(arguments_);
      // Relaxed initialization calls methods of what a host call returns
      // (`new URLSearchParams(location.search).get("id")`). The analysis does not track host
      // results: a callable the host returns is one it was handed (`handToHost`) or its own.
      return INITIALIZER_AMBIENT_VALUE;
    }
    if (value.kind === "literal") {
      unsupportedCall(call, modulePath);
      return INITIALIZER_AMBIGUOUS_VALUE;
    }
    // A class called without `new` throws its native TypeError.
    if (call.kind !== "New" && value.targets.some((target) => ClassDecl.is(target.node))) {
      unsupportedCall(call, modulePath);
      return INITIALIZER_AMBIGUOUS_VALUE;
    }
    if (value.ambiguous || value.targets.length !== 1) unsupportedCall(call, modulePath);
    return mergeValues(value.targets.map((target) => executeCallable(target, arguments_)));
  };

  /**
   * `new C(...)` of an authored class: its instance field initializers and constructor body run
   * now, a derived class's fields once `super(...)` has constructed its heritage (implicitly,
   * without a constructor). The instance is an object this lattice does not track.
   */
  const constructClass = (
    target: InitializerCallable,
    node: NormNode & { readonly kind: "ClassDecl" },
    arguments_: readonly InitializerValue[],
  ): InitializerValue => {
    const scope = newScope(target.closure);
    const heritage = target.heritage;
    const members = Array.from({ length: ClassDecl.memberCount(node) }, (_, index) =>
      ClassDecl.member(node, index),
    );
    const fields = (): void => {
      for (const member of members) {
        const value = ClassField.is(member)
          ? ClassField.static(member)
            ? undefined
            : ClassField.value(member)
          : ClassComputedField.is(member)
            ? ClassComputedField.value(member)
            : undefined;
        if (value !== undefined) handToHost(evaluateNode(value, target.modulePath, scope));
      }
    };
    const constructor = members.find(ClassConstructor.is);
    if (heritage === undefined) {
      fields();
      if (constructor === undefined) return INITIALIZER_AMBIGUOUS_VALUE;
    }
    // The heritage value the declaration read: a later write to its binding changes nothing.
    const base = heritage ?? INITIALIZER_UNDEFINED_VALUE;
    if (constructor === undefined) {
      constructSuper(base, arguments_, node, target.modulePath);
      fields();
      return INITIALIZER_AMBIGUOUS_VALUE;
    }
    constructions.push({ base, fields: heritage === undefined ? () => {} : fields });
    try {
      // A constructor's returned object replaces the instance: the host may run it.
      const returned = executeCallableBody(
        {
          key: `class-constructor:${target.key}`,
          modulePath: target.modulePath,
          node: ClassConstructor.method(constructor),
          closure: scope,
        },
        arguments_,
      );
      handToHost(returned);
    } finally {
      constructions.pop();
    }
    return INITIALIZER_AMBIGUOUS_VALUE;
  };
  /**
   * A `super(...)` call: an authored heritage class constructs here; any other heritage value is
   * invoked as a call is (`extends Error` constructs a standard value, an ambient class is a host
   * call).
   */
  const constructSuper = (
    base: InitializerValue,
    arguments_: readonly InitializerValue[],
    call: NormNode,
    modulePath: string,
  ): void => {
    if (base.kind === "callable" && !base.ambiguous && base.targets.length === 1) {
      const [target] = base.targets;
      if (ClassDecl.is(target!.node)) {
        executeCallable(target!, arguments_);
        return;
      }
    }
    handToHost(invokeValue(base, arguments_, call, modulePath));
  };

  const conditionalValue = (
    condition: NormNode | undefined,
    whenTrue: NormNode | undefined,
    whenFalse: NormNode | undefined,
    modulePath: string,
    scope: InitializerScope,
  ): InitializerValue => {
    if (condition === undefined) return INITIALIZER_AMBIGUOUS_VALUE;
    const truth = staticTruth(evaluateNode(condition, modulePath, scope));
    if (truth === true) {
      return whenTrue === undefined
        ? INITIALIZER_UNDEFINED_VALUE
        : evaluateNode(whenTrue, modulePath, scope);
    }
    if (truth === false) {
      return whenFalse === undefined
        ? INITIALIZER_UNDEFINED_VALUE
        : evaluateNode(whenFalse, modulePath, scope);
    }
    const originalState = scopeState(scope);
    const trueValue =
      whenTrue === undefined
        ? INITIALIZER_UNDEFINED_VALUE
        : evaluateNode(whenTrue, modulePath, scope);
    const trueState = scopeState(scope);
    restoreScopeState(originalState);
    const falseValue =
      whenFalse === undefined
        ? INITIALIZER_UNDEFINED_VALUE
        : evaluateNode(whenFalse, modulePath, scope);
    const falseState = scopeState(scope);
    joinScopeStates(trueState, falseState);
    return mergeValues([trueValue, falseValue]);
  };

  /** A member read of `receiver` (`Member`, `Index`, `ChainMember`, `ChainIndex`). */
  const memberValue = (receiver: InitializerValue): InitializerValue => {
    // A host method of a function (`f.call`, `f.bind`) can run it.
    handToHost(receiver);
    if (
      receiver.kind === "literal" ||
      (receiver.kind === "unknown" && receiver.origin === "ambient")
    )
      return INITIALIZER_AMBIENT_VALUE;
    // An untracked object's member, unless a host-held callable may have written the receiver's
    // binding (it may hold any callable that callable reaches).
    return receiver.kind === "unknown" && receiver.hostWrite === undefined
      ? INITIALIZER_UNTRACKED_MEMBER
      : INITIALIZER_AMBIGUOUS_VALUE;
  };
  /**
   * Evaluates call arguments in order; a spread and everything after it binds ambiguously, so a
   * callable among them is handed to the host (a member read of an ambiguous value is untracked).
   */
  const argumentValues = (
    arguments_: readonly NormNode[],
    modulePath: string,
    scope: InitializerScope,
  ): readonly InitializerValue[] => {
    const values = arguments_.map((argument) => evaluateNode(argument, modulePath, scope));
    const spreadAt = arguments_.findIndex((argument) => argument.kind === "Spread");
    if (spreadAt === -1) return values;
    for (const value of values.slice(spreadAt)) handToHost(value);
    return [...values.slice(0, spreadAt), INITIALIZER_SPREAD_ARGUMENTS];
  };
  /** Whether a value is `null`/`undefined`, when the lattice proves it either way. */
  const staticNullish = (value: InitializerValue): boolean | undefined => {
    switch (value.kind) {
      case "literal":
        return value.value === null || value.value === undefined;
      case "callable":
        return false;
      default:
        return undefined;
    }
  };
  /**
   * `base?.a.b()` runs as `base == null ? undefined : base.a.b()`: an optional segment whose
   * operand is nullish skips every later segment. A proved operand takes its one branch; an
   * unproved one evaluates the rest of the chain, then joins that state with the skipped state
   * and its value with `undefined`, exactly as `??` treats its right side. Segments evaluate as
   * their plain forms (`Member`, `Index`, `Call`), so the plain form's refusals apply.
   */
  const optionalChainValue = (
    node: NormNode & { readonly kind: "OptionalChain" },
    modulePath: string,
    scope: InitializerScope,
  ): InitializerValue => {
    const segments = OptionalChain.segments(node);
    const segmentValue = (
      value: InitializerValue,
      segment: (typeof segments)[number],
    ): InitializerValue => {
      if (ChainMember.is(segment)) return memberValue(value);
      if (ChainIndex.is(segment)) {
        evaluateNode(ChainIndex.index(segment), modulePath, scope);
        return memberValue(value);
      }
      const arguments_ = argumentValues(ChainCall.args(segment), modulePath, scope);
      return invokeValue(value, arguments_, segment, modulePath);
    };
    const evaluateFrom = (value: InitializerValue, start: number): InitializerValue => {
      for (let index = start; index < segments.length; index += 1) {
        const segment = segments[index]!;
        if (ChainSegment.mode(segment) === OPTIONAL_CHAIN_ATOM) {
          const nullish = staticNullish(value);
          if (nullish === true) return INITIALIZER_UNDEFINED_VALUE;
          if (nullish === undefined) {
            const skippedState = scopeState(scope);
            const evaluated = evaluateFrom(segmentValue(value, segment), index + 1);
            joinScopeStates(skippedState, scopeState(scope));
            // An ambient host value already admits `undefined`; it stays ambient.
            return evaluated.kind === "unknown" && evaluated.origin === "ambient"
              ? evaluated
              : mergeValues([INITIALIZER_UNDEFINED_VALUE, evaluated]);
          }
        }
        value = segmentValue(value, segment);
      }
      return value;
    };
    return evaluateFrom(evaluateNode(OptionalChain.base(node), modulePath, scope), 0);
  };

  /** Assigns the nearest lexical binding named `name`; an unbound name is a host global. */
  const writeIdentifier = (
    name: string,
    value: InitializerValue,
    scope: InitializerScope,
  ): void => {
    for (
      let cursor: InitializerScope | undefined = scope;
      cursor !== undefined;
      cursor = cursor.parent
    ) {
      noteRead(cursor);
      if (!cursor.values.has(name)) continue;
      writeValue(cursor, name, value);
      return;
    }
  };

  /**
   * A destructuring assignment stores into each leaf what its binding counterpart binds
   * (`bindNames`): the member read of its source, joined with its default's value. A leaf's
   * reference evaluates first, then its default, then a nested pattern's leaves.
   */
  const assignPattern = (
    pattern: NormNode,
    value: InitializerValue,
    modulePath: string,
    scope: InitializerScope,
  ): void => {
    const member = memberValue(value);
    for (const child of assignPatternItems(pattern)) {
      const leaf: NormNode = AssignPatternProp.is(child)
        ? AssignPatternProp.target(child)
        : AssignDefault.is(child)
          ? AssignDefault.target(child)
          : AssignRest.is(child)
            ? AssignRest.target(child)
            : child;
      const fallback = AssignPatternProp.is(child)
        ? AssignPatternProp.default(child)
        : AssignDefault.is(child)
          ? AssignDefault.default(child)
          : undefined;
      const nested = isAssignPattern(leaf);
      // A member leaf's object and key evaluate before its default.
      if (!nested && !Ident.is(leaf) && !Missing.is(leaf)) evaluateNode(leaf, modulePath, scope);
      const stored = withDefault(member, fallback, modulePath, scope);
      if (nested) assignPattern(leaf, stored, modulePath, scope);
      else if (Ident.is(leaf)) writeIdentifier(Ident.name(leaf), stored, scope);
      // A property of an object the lattice does not track.
      else if (!Missing.is(leaf)) handToHost(stored);
    }
  };

  evaluateNode = (node, modulePath, scope): InitializerValue => {
    // Split kind: a CollectionDecl is not a call and has no callee; it evaluates its children and
    // yields the ambiguous value.
    if (CollectionDecl.is(node)) {
      evaluateRuntimeChildren(node, modulePath, scope);
      return INITIALIZER_AMBIGUOUS_VALUE;
    }
    // Split kind: an inline server function is not a statement; the declaration case below
    // yielded the ambiguous value for it without reading its body.
    if (InlineServerFunction.is(node)) return INITIALIZER_AMBIGUOUS_VALUE;
    switch (node.kind) {
      case "Ident":
        return readIdentifier(modulePath, Ident.name(node), scope);
      case "BoolLit":
        return { kind: "literal", value: BoolLit.value(node) === "true" };
      case "NullLit":
        return { kind: "literal", value: null };
      case "NumLit":
        return { kind: "literal", value: Number(NumLit.value(node)) };
      case "StrLit":
        return { kind: "literal", value: StrLit.value(node) };
      case "Unary": {
        evaluateNode(Unary.operand(node), modulePath, scope);
        return Unary.op(node) === "void"
          ? INITIALIZER_UNDEFINED_VALUE
          : INITIALIZER_AMBIGUOUS_VALUE;
      }
      case "Arrow":
        return callable(node, modulePath, scope, `arrow:${modulePath}:${node.id}:${scope.id}`);
      case "FunctionExpr": {
        const localName = FunctionExpr.name(node);
        if (localName === undefined) {
          return callable(
            node,
            modulePath,
            scope,
            `function-expression:${modulePath}:${node.id}:${scope.id}`,
          );
        }
        const namedScope = newScope(scope);
        const value = callable(
          node,
          modulePath,
          namedScope,
          `function-expression:${modulePath}:${node.id}:${namedScope.id}`,
        );
        writeValue(namedScope, localName, value);
        return value;
      }
      case "OptionalChain":
        return optionalChainValue(node, modulePath, scope);
      case "Call":
      case "New": {
        const invoked = Call.is(node)
          ? { callee: Call.callee(node), args: Call.args(node) }
          : New.is(node)
            ? { callee: New.callee(node), args: New.args(node) }
            : undefined;
        if (invoked === undefined) {
          unsupportedCall(node, modulePath);
          return INITIALIZER_AMBIGUOUS_VALUE;
        }
        if (invoked.callee.kind === "Super") {
          const arguments_ = argumentValues(invoked.args, modulePath, scope);
          const construction = constructions.at(-1);
          if (construction === undefined) {
            unsupportedCall(node, modulePath);
            return INITIALIZER_AMBIGUOUS_VALUE;
          }
          constructSuper(construction.base, arguments_, node, modulePath);
          construction.fields();
          return INITIALIZER_AMBIGUOUS_VALUE;
        }
        const calleeValue = evaluateNode(invoked.callee, modulePath, scope);
        const arguments_ = argumentValues(invoked.args, modulePath, scope);
        return invokeValue(calleeValue, arguments_, node, modulePath);
      }
      case "Cond":
        return conditionalValue(
          Cond.test(node),
          Cond.consequent(node),
          Cond.alternate(node),
          modulePath,
          scope,
        );
      case "Logical": {
        const rightNode = Logical.right(node);
        const left = evaluateNode(Logical.left(node), modulePath, scope);
        const truth = staticTruth(left);
        const operator = Logical.op(node);
        if (
          (operator === "&&" && truth === false) ||
          (operator === "||" && truth === true) ||
          (operator === "??" &&
            left.kind === "literal" &&
            left.value !== null &&
            left.value !== undefined)
        )
          return left;
        if (
          (operator === "&&" && truth === true) ||
          (operator === "||" && truth === false) ||
          (operator === "??" &&
            left.kind === "literal" &&
            (left.value === null || left.value === undefined))
        ) {
          return evaluateNode(rightNode, modulePath, scope);
        }
        const skippedState = scopeState(scope);
        const right = evaluateNode(rightNode, modulePath, scope);
        const rightState = scopeState(scope);
        joinScopeStates(skippedState, rightState);
        return mergeValues([left, right]);
      }
      case "Member":
        return memberValue(evaluateNode(Member.object(node), modulePath, scope));
      case "PrivateMember":
        return memberValue(evaluateNode(PrivateMember.object(node), modulePath, scope));
      case "Index": {
        const receiver = evaluateNode(Index.object(node), modulePath, scope);
        evaluateNode(Index.index(node), modulePath, scope);
        return memberValue(receiver);
      }
      case "If": {
        const completion = executeStatement(node, modulePath, scope);
        return completion?.kind === "return" || completion?.kind === "throw"
          ? completion.value
          : INITIALIZER_UNDEFINED_VALUE;
      }
      case "Assign": {
        const target = Assign.target(node);
        const right = evaluateNode(Assign.value(node), modulePath, scope);
        // A compound assignment (`x += y`) combines the old value; only `=` stores the right side.
        const assigned = Assign.op(node) === "=" ? right : INITIALIZER_AMBIGUOUS_VALUE;
        if (Ident.is(target)) {
          writeIdentifier(Ident.name(target), assigned, scope);
          return assigned;
        }
        // A property of an object the lattice does not track (`window.onload = f`).
        if (!isAssignPattern(target)) {
          evaluateNode(target, modulePath, scope);
          handToHost(right);
          return assigned;
        }
        assignPattern(target, right, modulePath, scope);
        return assigned;
      }
      case "Update": {
        const target = Update.target(node);
        if (Ident.is(target)) {
          writeIdentifier(Ident.name(target), INITIALIZER_AMBIGUOUS_VALUE, scope);
        } else {
          evaluateNode(target, modulePath, scope);
        }
        return INITIALIZER_AMBIGUOUS_VALUE;
      }
      case "VarDecl": {
        // `let x;` (no initializer) binds `undefined`.
        const init = VarDecl.init(node);
        const value =
          init === undefined ? INITIALIZER_UNDEFINED_VALUE : evaluateNode(init, modulePath, scope);
        bindNames(VarDecl.target(node), value, scope, modulePath);
        return value;
      }
      case "FuncDecl":
      case "InlineServerCallableDecl":
      case "ComponentDecl": {
        const localName = declarationLocalNames(node)[0];
        return localName === undefined
          ? INITIALIZER_AMBIGUOUS_VALUE
          : scopeValue(scope, localName).value;
      }
      case "ClassDecl": {
        // A class binds like `let`: ambiguous (hoisted) until its declaration runs. Its heritage
        // and static initializers run now. Its instances are objects this lattice does not track,
        // so the host may run any member at a later host call: the class is handed to the host.
        if (!ClassDecl.is(node)) return INITIALIZER_AMBIGUOUS_VALUE;
        const heritage = ClassDecl.heritage(node);
        const value: InitializerValue = {
          kind: "callable",
          targets: [
            {
              key: `class:${modulePath}:${node.id}:${scope.id}`,
              modulePath,
              node,
              closure: scope,
              ...(heritage === undefined
                ? {}
                : { heritage: evaluateNode(heritage, modulePath, scope) }),
            },
          ],
          ambiguous: false,
        };
        writeValue(scope, ClassDecl.name(node), value);
        handToHost(value);
        // Computed keys evaluate at definition, in source order; ToPropertyKey may call a key's
        // `toString`, so each key is handed to the host. Static fields then initialize.
        for (let index = 0; index < ClassDecl.memberCount(node); index += 1) {
          const member = ClassDecl.member(node, index);
          const key = ClassComputedField.is(member)
            ? ClassComputedField.key(member)
            : ClassComputedMethod.is(member)
              ? ClassComputedMethod.key(member)
              : undefined;
          if (key !== undefined) handToHost(evaluateNode(key, modulePath, scope));
        }
        for (let index = 0; index < ClassDecl.memberCount(node); index += 1) {
          const member = ClassDecl.member(node, index);
          if (!ClassField.is(member) || !ClassField.static(member)) continue;
          const initializer = ClassField.value(member);
          if (initializer !== undefined) handToHost(evaluateNode(initializer, modulePath, scope));
        }
        return value;
      }
      case "EnumDecl": {
        // An enum binds like `let` to an object of primitives; its member initializers are
        // constant enum expressions (`enumMembers`), so they run nothing and read no binding.
        if (!EnumDecl.is(node)) return INITIALIZER_AMBIGUOUS_VALUE;
        writeValue(scope, EnumDecl.name(node), INITIALIZER_AMBIGUOUS_VALUE);
        return INITIALIZER_AMBIGUOUS_VALUE;
      }
      case "DynamicImport": {
        // A host Promise of a namespace: its reactions run after initialization.
        evaluateRuntimeChildren(node, modulePath, scope);
        return INITIALIZER_AMBIENT_VALUE;
      }
      case "Block": {
        const completion = executeBlock(node, modulePath, scope);
        return completion?.kind === "return" || completion?.kind === "throw"
          ? completion.value
          : INITIALIZER_UNDEFINED_VALUE;
      }
      case "Element": {
        if (!Element.is(node)) return INITIALIZER_AMBIGUOUS_VALUE;
        const tag = Element.tag(node);
        // The renderer calls a component tag, and may call any callable among its attributes and
        // children.
        if (componentTagReads && isJsxComponentTag(tag)) {
          handToHost(readIdentifier(modulePath, tag.split(".")[0]!, scope));
        }
        const ref = Element.ref(node);
        for (const child of [
          ...Element.attrs(node),
          ...(ref === undefined ? [] : [ref]),
          ...Element.content(node),
        ]) {
          handToHost(evaluateNode(child, modulePath, scope));
          // The renderer assigns the element to an intrinsic element's `ref` binding once. A
          // component receives a setter it may keep and call at any later host call.
          const refTarget = jsxRefTarget(child);
          if (refTarget === undefined) continue;
          if (!isJsxComponentTag(tag)) {
            writeIdentifier(refTarget, INITIALIZER_AMBIGUOUS_VALUE, scope);
            continue;
          }
          for (const [cell, localName] of bindingCells(modulePath, refTarget, scope)) {
            addHostMark({
              scope: cell,
              localName,
              flags: HOST_WRITES,
              write: {
                hostWrittenBinding: localName,
                hostCallbackModulePath: modulePath,
                hostCallbackNodeId: node.id,
              },
            });
          }
        }
        return INITIALIZER_AMBIGUOUS_VALUE;
      }
      default: {
        evaluateRuntimeChildren(node, modulePath, scope);
        return INITIALIZER_AMBIGUOUS_VALUE;
      }
    }
  };
  /**
   * Runtime analysis: every child outside a type edge, in order (types are erased). The node's
   * value is ambiguous, so a callable child is handed to the host: an object or array keeps it
   * where only the host can call it. An expression statement discards its value.
   */
  const evaluateRuntimeChildren = (
    node: NormNode,
    modulePath: string,
    scope: InitializerScope,
  ): void => {
    const discards = node.kind === "ExprStmt";
    for (let index = 0; index < childCount(node); index += 1) {
      if (!isRuntimeChild(node, index)) continue;
      const value = evaluateNode(childAt(node, index), modulePath, scope);
      if (!discards) handToHost(value);
    }
  };

  /**
   * A loop with no proved trip count: `iterate` runs one iteration from the current state, and the
   * state becomes the join of zero or more iterations, repeated until it stops changing. The value
   * lattice is finite, so the join settles; one that has not after `MAX_LOOP_ROUNDS` refuses. A
   * `break` or `continue` ends an iteration, also one that only some paths take; a `return`
   * from the body joins the callable's other exits, and a `throw` ends its path.
   */
  const settleLoop = (
    node: NormNode,
    modulePath: string,
    loopScope: InitializerScope,
    iterate: () => InitializerCompletion | undefined,
  ): undefined => {
    let joined = scopeState(loopScope);
    for (let round = 0; round < MAX_LOOP_ROUNDS; round += 1) {
      const frame: CompletionFrame & { readonly kind: "loop" } = {
        kind: "loop",
        settled: true,
        ends: [],
      };
      const completion = withFrame(frame, iterate);
      if (completion?.kind === "return" || completion?.kind === "throw") {
        if (!recordCompletion(completion, scopeState(loopScope))) {
          unsupportedControlFlow(node, modulePath, "ambiguous-initializer-completion");
          return undefined;
        }
        // This path left the loop: the iteration ends are only those other paths took.
        restoreScopeState(joined);
      }
      for (const end of frame.ends) joinScopeStates(scopeState(loopScope), end);
      joinScopeStates(joined, scopeState(loopScope));
      const next = scopeState(loopScope);
      if (sameScopeState(joined, next)) return undefined;
      joined = next;
    }
    unsupportedControlFlow(node, modulePath, "ambiguous-initializer-loop");
    return undefined;
  };

  /**
   * The completion of a statement that took one of two paths from one state, each with its
   * completion and the state it ended in (`If` branches; a `try` block and its catch block).
   */
  const joinPaths = (
    node: NormNode,
    modulePath: string,
    whenTrue: InitializerCompletion | undefined,
    trueState: ScopeState,
    whenFalse: InitializerCompletion | undefined,
    falseState: ScopeState,
  ): InitializerCompletion | undefined => {
    restoreScopeState(falseState);
    // One branch leaves while the other falls through: its frame joins it, and the
    // statement continues in the fall-through state.
    if ((whenTrue === undefined) !== (whenFalse === undefined)) {
      const [taken, takenState, fallState] =
        whenTrue === undefined
          ? [whenFalse!, falseState, trueState]
          : [whenTrue, trueState, falseState];
      if (recordCompletion(taken, takenState)) {
        restoreScopeState(fallState);
        return undefined;
      }
    }
    // A throwing branch is dropped (`recordCompletion`): the statement completes as the other.
    if (whenTrue?.kind === "throw" && whenFalse !== undefined && whenFalse.kind !== "throw") {
      return whenFalse;
    }
    if (whenFalse?.kind === "throw" && whenTrue !== undefined && whenTrue.kind !== "throw") {
      restoreScopeState(trueState);
      return whenTrue;
    }
    // Both leave, to different frames (`return` and `continue`): each joins its own.
    if (
      whenTrue !== undefined &&
      whenFalse !== undefined &&
      whenTrue.kind !== whenFalse.kind &&
      recordCompletion(whenTrue, trueState) &&
      recordCompletion(whenFalse, falseState)
    ) {
      return INITIALIZER_ENDED_PATH;
    }
    joinScopeStates(trueState, falseState);
    if (
      whenTrue !== undefined &&
      whenFalse !== undefined &&
      (whenTrue.kind === "return" || whenTrue.kind === "throw") &&
      whenTrue.kind === whenFalse.kind
    ) {
      return {
        kind: whenTrue.kind,
        value: mergeValues([whenTrue.value, whenFalse.value]),
      };
    }
    if (
      whenTrue !== undefined &&
      whenFalse !== undefined &&
      (whenTrue.kind === "break" || whenTrue.kind === "continue") &&
      whenTrue.kind === whenFalse.kind
    )
      return whenTrue;
    if (whenTrue !== undefined || whenFalse !== undefined) {
      unsupportedControlFlow(node, modulePath, "ambiguous-initializer-completion");
    }
    return undefined;
  };

  executeStatement = (node, modulePath, scope): InitializerCompletion | undefined => {
    switch (node.kind) {
      case "FuncDecl":
      case "InlineServerCallableDecl":
      case "ComponentDecl":
        return undefined;
      case "Return": {
        const returned = Return.is(node) ? Return.value(node) : undefined;
        return {
          kind: "return",
          value:
            returned === undefined
              ? INITIALIZER_UNDEFINED_VALUE
              : evaluateNode(returned, modulePath, scope),
        };
      }
      case "Throw": {
        // A thrown value reaches whatever catches it, as an untracked catch binding may.
        const thrown = evaluateNode(Throw.value(node), modulePath, scope);
        handToHost(thrown);
        return { kind: "throw", value: thrown };
      }
      case "Break":
        return { kind: "break" };
      case "Continue":
        return { kind: "continue" };
      case "Block":
        return executeBlock(node, modulePath, scope);
      case "Try": {
        if (!Try.is(node)) return undefined;
        const entry = scopeState(scope);
        let completion = executeStatement(Try.block(node), modulePath, scope);
        const catchBinder = Try.catchBinding(node);
        const catchBlock = Try.catchBlock(node);
        if (catchBlock !== undefined) {
          const runCatch = (thrown: InitializerValue): InitializerCompletion | undefined => {
            const catchScope = newScope(scope);
            if (catchBinder !== undefined) bindNames(catchBinder, thrown, catchScope, modulePath);
            return executeStatement(catchBlock, modulePath, catchScope);
          };
          if (completion?.kind === "throw") completion = runCatch(completion.value);
          else if (mayThrow(Try.block(node))) {
            // Any call or read in the try block may throw, so the catch block may run from any
            // state the block passed through: the join of its entry and end stands for them.
            const tried = scopeState(scope);
            joinScopeStates(scopeState(scope), entry);
            const caught = runCatch(INITIALIZER_AMBIGUOUS_VALUE);
            completion = joinPaths(node, modulePath, completion, tried, caught, scopeState(scope));
          }
        }
        const finallyBlock = Try.finallyBlock(node);
        if (finallyBlock !== undefined) {
          const finallyCompletion = executeStatement(finallyBlock, modulePath, scope);
          if (finallyCompletion !== undefined) completion = finallyCompletion;
        }
        return completion;
      }
      case "If": {
        const truth = staticTruth(evaluateNode(If.test(node), modulePath, scope));
        const executeBranch = (branch: NormNode | undefined): InitializerCompletion | undefined =>
          branch === undefined ? undefined : executeStatement(branch, modulePath, scope);
        if (truth === true) return executeBranch(If.consequent(node));
        if (truth === false) return executeBranch(If.alternate(node));
        const originalState = scopeState(scope);
        const whenTrue = executeBranch(If.consequent(node));
        const trueState = scopeState(scope);
        restoreScopeState(originalState);
        const whenFalse = executeBranch(If.alternate(node));
        const falseState = scopeState(scope);
        return joinPaths(node, modulePath, whenTrue, trueState, whenFalse, falseState);
      }
      case "While": {
        const truth = staticTruth(evaluateNode(While.test(node), modulePath, scope));
        if (truth === false) return undefined;
        if (truth === undefined) {
          return settleLoop(node, modulePath, scope, () => {
            const completion = executeStatement(While.body(node), modulePath, scope);
            evaluateNode(While.test(node), modulePath, scope);
            return completion;
          });
        }
        // A `break` may end it: zero or more iterations stand for the ones that run.
        if (containsLoopBreak(While.body(node))) {
          return settleLoop(node, modulePath, scope, () =>
            executeStatement(While.body(node), modulePath, scope),
          );
        }
        const completion = withFrame(PROVED_LOOP_FRAME, () =>
          executeStatement(While.body(node), modulePath, scope),
        );
        if (completion?.kind === "break") return undefined;
        if (completion?.kind === "return" || completion?.kind === "throw") return completion;
        unsupportedControlFlow(node, modulePath, "unbounded-initializer-loop");
        return undefined;
      }
      case "ForOf": {
        const iterable = ForOf.iterable(node);
        const body = ForOf.body(node);
        const target = ForOf.target(node);
        const elements = ArrayLit.is(iterable) ? ArrayLit.elements(iterable) : undefined;
        if (elements !== undefined && elements.every((element) => element.kind !== "Spread")) {
          for (const element of elements) {
            const value = evaluateNode(element, modulePath, scope);
            const loopScope = newScope(scope);
            bindNames(target, value, loopScope, modulePath);
            const completion = withFrame(PROVED_LOOP_FRAME, () =>
              executeStatement(body, modulePath, loopScope),
            );
            if (completion?.kind === "break") return undefined;
            if (completion?.kind === "return" || completion?.kind === "throw") {
              return completion;
            }
          }
          return undefined;
        }
        const value = evaluateNode(iterable, modulePath, scope);
        const loopScope = newScope(scope);
        // A non-literal iterable has an unknown cardinality: zero or more iterations.
        return settleLoop(node, modulePath, loopScope, () => {
          bindNames(target, value, loopScope, modulePath);
          return executeStatement(body, modulePath, loopScope);
        });
      }
      case "For": {
        // A `for` has no proved trip count: run the init, then settle zero or more iterations.
        const loopScope = newScope(scope);
        if (!For.is(node)) return undefined;
        const declarations = For.initDeclarations(node);
        const initExpression = For.initExpression(node);
        const test = For.test(node);
        const update = For.update(node);
        hoistDeclarations(declarations, modulePath, loopScope);
        for (const declaration of declarations)
          executeStatement(declaration, modulePath, loopScope);
        if (initExpression !== undefined) evaluateNode(initExpression, modulePath, loopScope);
        if (test !== undefined) evaluateNode(test, modulePath, loopScope);
        return settleLoop(node, modulePath, loopScope, () => {
          const completion = executeStatement(For.body(node), modulePath, loopScope);
          if (update !== undefined) evaluateNode(update, modulePath, loopScope);
          if (test !== undefined) evaluateNode(test, modulePath, loopScope);
          return completion;
        });
      }
      case "SwitchStmt": {
        if (!SwitchStmt.is(node)) return undefined;
        const discriminant = evaluateNode(SwitchStmt.discriminant(node), modulePath, scope);
        const clauses = SwitchStmt.clauses(node);
        const tests = clauses.map((clause) =>
          Case.is(clause) ? evaluateNode(Case.test(clause), modulePath, scope) : undefined,
        );
        const statementsOf = (clause: (typeof clauses)[number]) =>
          Case.is(clause) ? Case.statements(clause) : Default.statements(clause);
        /** Runs the clauses from `entry`, falling through, to the first completion. */
        const runFrom = (entry: number): InitializerCompletion | undefined =>
          withFrame(SWITCH_FRAME, () => {
            for (const clause of clauses.slice(entry)) {
              for (const statement of statementsOf(clause)) {
                const completion = executeStatement(statement, modulePath, scope);
                if (completion !== undefined) return completion;
              }
            }
            return undefined;
          });
        const defaultIndex = clauses.findIndex((clause) => Default.is(clause));
        if (
          discriminant.kind === "literal" &&
          tests.every((test) => test === undefined || test.kind === "literal")
        ) {
          // Literal tests decide the entry clause, as `===` does.
          const matched = tests.findIndex(
            (test) => test?.kind === "literal" && test.value === discriminant.value,
          );
          const entry = matched >= 0 ? matched : defaultIndex;
          if (entry < 0) return undefined;
          const completion = runFrom(entry);
          return completion?.kind === "break" ? undefined : completion;
        }
        // Any clause may be entered: the state after is the join of every way out (each clause
        // run to its first completion, and no match without `default`). Only `break` leaves.
        const entry = scopeState(scope);
        const exits: ReturnType<typeof scopeState>[] = defaultIndex < 0 ? [entry] : [];
        for (let index = 0; index < clauses.length; index += 1) {
          restoreScopeState(entry);
          const completion = runFrom(index);
          if (completion === undefined || completion.kind === "break") {
            exits.push(scopeState(scope));
          } else if (!recordCompletion(completion, scopeState(scope))) {
            unsupportedControlFlow(node, modulePath, "ambiguous-initializer-completion");
            return undefined;
          }
        }
        // Every clause returned, continued or threw: nothing follows the statement.
        if (exits.length === 0) return INITIALIZER_ENDED_PATH;
        restoreScopeState(exits[0]!);
        for (const exit of exits.slice(1)) joinScopeStates(scopeState(scope), exit);
        return undefined;
      }
      default:
        evaluateNode(node, modulePath, scope);
        return undefined;
    }
  };

  // Fresh scopes are hoisted before any step runs, in roster order as in a cold run; retained
  // ones are kept.
  const hoisted: (readonly [NfViewUnitPieces, InitializerScope])[] = [];
  const scopeChanges: (readonly [string, InitializerScope | undefined])[] = removed.map((path) => [
    path,
    undefined,
  ]);
  for (const path of dirty === undefined ? pieces.keys() : [...dirty].sort(compareText)) {
    currentStep = path;
    const scope = newScope();
    scopeChanges.push([path, scope]);
    hoisted.push([pieces.get(path)!, scope]);
  }
  moduleScopes =
    previous === undefined
      ? new Map(hoisted.map(([{ module }, scope]) => [module.path, scope]))
      : withChanges(previous.scopes, scopeChanges);
  for (const [{ module }, scope] of hoisted) {
    currentStep = module.path;
    hoistDeclarations(module.body, module.path, scope);
  }
  // The steps run in evaluation order; a retained step is visited only to replay its host marks.
  const visits =
    dirty === undefined
      ? positions.order
      : [
          ...dirty,
          ...[...previous!.marked.keys()].filter((path) => !dirty.has(path) && pieces.has(path)),
        ].sort((left, right) => position.get(left)! - position.get(right)!);
  const traces: (readonly [string, InitializerStepTrace])[] = [];
  const evaluated: string[] = [];
  for (const path of visits) {
    if (!fresh(path)) {
      for (const row of previous!.marked.get(path)!) applyHostMark(row, path);
      continue;
    }
    const { module } = pieces.get(path)!;
    currentStep = path;
    reads = new Set();
    sink = [];
    stepMarks = [];
    hostHeld = new Set();
    previousWriteMarks = new Set(
      (previous?.steps.get(path)?.hostMarks ?? [])
        .filter((row) => (row.flags & HOST_WRITES) !== 0)
        .map((row) => `${row.scope.id}:${row.localName}`),
    );
    const scope = moduleScopes.get(path)!;
    for (const root of module.body) executeStatement(root, path, scope);
    reads.delete(path);
    traces.push([
      path,
      Object.freeze({
        reads,
        diagnostics: Object.freeze(sink),
        hostMarks: Object.freeze(stepMarks),
      }),
    ]);
    evaluated.push(path);
  }
  workCount("nf.initializer.steps-evaluated", evaluated.length);
  const state = initializerStateAfter(previous, removed, traces);
  return {
    state: Object.freeze({
      ...state,
      scopes: moduleScopes,
      nextScopeId,
      crossModuleWrites: crossModuleWrites || (dirty !== undefined && previous!.crossModuleWrites),
    }),
    diagnostics: [...state.refused]
      .sort(([left], [right]) => position.get(left)! - position.get(right)!)
      .flatMap(([, diagnostics]) => diagnostics),
    evaluated,
  };
}

/**
 * The step tables after a run: `previous`'s (none for a cold run) without the removed modules'
 * steps, with each run step's trace. A step's readers change only where its reads did.
 */
function initializerStateAfter(
  previous: InitializerEvaluationState | undefined,
  removed: readonly string[],
  traces: readonly (readonly [string, InitializerStepTrace])[],
): Pick<InitializerEvaluationState, "steps" | "readers" | "marked" | "refused"> {
  const changes: (readonly [string, InitializerStepTrace | undefined])[] = [
    ...removed.map((path) => [path, undefined] as const),
    ...traces,
  ];
  const readers = new Map<string, Set<string>>();
  const edit = (read: string, reader: string, add: boolean): void => {
    let rows = readers.get(read);
    if (rows === undefined) readers.set(read, (rows = new Set(previous?.readers.get(read))));
    if (add) rows.add(reader);
    else rows.delete(reader);
  };
  for (const [path, trace] of changes) {
    const before = previous?.steps.get(path)?.reads;
    const after = trace?.reads;
    if (before !== undefined && after !== undefined && sameSet(before, after)) continue;
    for (const read of before ?? []) if (after?.has(read) !== true) edit(read, path, false);
    for (const read of after ?? []) if (before?.has(read) !== true) edit(read, path, true);
  }
  const empty = new Map<never, never>();
  return {
    steps: withChanges(previous?.steps ?? empty, changes),
    readers: withChanges(
      previous?.readers ?? empty,
      [...readers].map(([read, rows]) => [
        read,
        rows.size === 0 ? undefined : Object.freeze([...rows]),
      ]),
    ),
    marked: withChanges(
      previous?.marked ?? empty,
      changes.map(([path, trace]) => [
        path,
        trace === undefined || trace.hostMarks.length === 0 ? undefined : trace.hostMarks,
      ]),
    ),
    refused: withChanges(
      previous?.refused ?? empty,
      changes.map(([path, trace]) => [
        path,
        trace === undefined || trace.diagnostics.length === 0 ? undefined : trace.diagnostics,
      ]),
    ),
  };
}

const sameStrings = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

function sameSet<T>(left: ReadonlySet<T>, right: ReadonlySet<T>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

// ── relaxed profile ─────────────────────

type RelaxedKindPosture = "supported" | "unsupported-construct" | "unsupported-server-form";

/**
 * Closed program posture: what the shared evaluator's relaxed mode evaluates.
 * Position rules for components, fragments and refs are checked by
 * `validateRelaxedSyntax`. Native Router constructors are supported only as
 * exact top-level client initializers, and a solid-js core action declaration
 * (`CoreActionDecl`) only on the client projection. Server forms other than a top-level
 * `"use server"` function (`FuncDecl[server]`) refuse with a typed repair.
 */
export const RELAXED_KIND_POSTURE: Readonly<Record<NormKind, RelaxedKindPosture>> = Object.freeze({
  Module: "supported",
  Block: "supported",
  Missing: "supported",
  // Catalog metadata is outside executable walks.
  Instance: "supported",
  InstanceMember: "supported",
  Assembly: "supported",
  VarDecl: "supported",
  ExprStmt: "supported",
  Return: "supported",
  If: "supported",
  While: "supported",
  ForOf: "supported",
  For: "supported",
  VarDeclList: "supported",
  SwitchStmt: "supported",
  Case: "supported",
  Default: "supported",
  Break: "supported",
  Continue: "supported",
  FuncDecl: "supported",
  InlineServerCallableDecl: "unsupported-server-form",
  // A linked view replaces each inline site with a reference; any site left refuses.
  InlineServerFunction: "unsupported-server-form",
  CoreActionDecl: "unsupported-server-form",
  RouterClientActionDecl: "unsupported-server-form",
  RouterServerActionDecl: "unsupported-server-form",
  RouterClientQueryDecl: "unsupported-server-form",
  RouterServerQueryDecl: "unsupported-server-form",
  // Erased: TypeScript emits nothing for a type or interface declaration,
  // and the relaxed evaluator skips it (#982).
  TypeAliasDecl: "supported",
  InterfaceDecl: "supported",
  InterfaceHeritageList: "supported",
  InterfaceMembers: "supported",
  // A module-level import is skipped: its bindings are linked alias cells.
  ImportDecl: "supported",
  NamespaceImportDecl: "supported",
  SideEffectImport: "supported",
  // Module level, or hoisted in a function body like a function declaration.
  ComponentDecl: "supported",
  // NF validation keeps them in the ComponentDecl params field.
  ComponentParams: "supported",
  ComponentPropsParam: "supported",
  Ident: "supported",
  // The nearest receiver binding: a non-arrow function's call receiver, else `undefined`.
  This: "supported",
  // The table's frozen public environment (`relaxed-ambient.ts` `IMPORT_META_ENV_ROW`).
  ImportMetaEnv: "supported",
  NumLit: "supported",
  StrLit: "supported",
  BoolLit: "supported",
  NullLit: "supported",
  TemplateLit: "supported",
  TaggedTemplate: "unsupported-construct",
  Unary: "supported",
  // Resumable positions of an async function only
  // (`validateAwaitPositions`).
  Await: "supported",
  // Statement level of a sync generator body only (`awaitPositionsOf`).
  Yield: "supported",
  Binary: "supported",
  Logical: "supported",
  Cond: "supported",
  Assign: "supported",
  Update: "supported",
  Call: "supported",
  CollectionDecl: "supported",
  DynamicImport: "supported",
  Member: "supported",
  Index: "supported",
  OptionalChain: "supported",
  ChainMember: "supported",
  ChainIndex: "supported",
  ChainCall: "supported",
  Arrow: "supported",
  FunctionExpr: "supported",
  ParamList: "supported",
  Param: "supported",
  PatternParam: "supported",
  ObjectLit: "supported",
  Prop: "supported",
  // Object methods evaluate as method closures; async-generator methods refuse
  // by their `FunctionExpr` flavor.
  MethodProp: "supported",
  ComputedProp: "supported",
  ComputedMethodProp: "supported",
  ArrayLit: "supported",
  TypeAnn: "supported",
  // Type space: annotations, like their `TypeAnn`.
  ComputedPatternProp: "supported",
  TypeRef: "supported",
  TypeKeyword: "supported",
  LiteralType: "supported",
  TemplateType: "supported",
  UnionType: "supported",
  IntersectionType: "supported",
  ArrayType: "supported",
  TupleType: "supported",
  OptionalType: "supported",
  RestType: "supported",
  NamedTupleMember: "supported",
  FunctionType: "supported",
  ConstructorType: "supported",
  ObjectType: "supported",
  PropertySig: "supported",
  MethodSig: "supported",
  GetterSig: "supported",
  SetterSig: "supported",
  CallSig: "supported",
  ConstructSig: "supported",
  IndexSig: "supported",
  ComputedPropertySig: "supported",
  ComputedMethodSig: "supported",
  ComputedGetterSig: "supported",
  ComputedSetterSig: "supported",
  ComputedName: "supported",
  TypeOperator: "supported",
  IndexedAccessType: "supported",
  ConditionalType: "supported",
  InferType: "supported",
  MappedType: "supported",
  TypeQuery: "supported",
  ImportType: "supported",
  ImportAttrs: "supported",
  ThisType: "supported",
  TypePredicate: "supported",
  TypeArgs: "supported",
  // Erased type parameters of a type alias or generic function; the
  // evaluator never reads them.
  TypeParams: "supported",
  TypeParam: "supported",
  // `x as T` and `x!` evaluate `x` (and `(o.m as T)()` keeps the receiver).
  AsExpr: "supported",
  NonNull: "supported",
  Element: "supported",
  AttrList: "supported",
  // Not as an intrinsic element's child (validateRelaxedSyntax): the
  // installed compiler refuses that too. NF validation already refuses a
  // Fragment statement.
  Fragment: "supported",
  Attr: "supported",
  SpreadAttr: "supported",
  JsxText: "supported",
  // Ref expression kinds are checked by validateRelaxedSyntax.
  RefWire: "supported",
  // NF validation admits it only for component props and template row binders.
  PropRead: "supported",
  New: "supported",
  Throw: "supported",
  Try: "supported",
  Spread: "supported",
  ArrayPattern: "supported",
  ObjectPattern: "supported",
  PatternProp: "supported",
  PatternDefault: "supported",
  RestElement: "supported",
  // Each top-level `ClassDecl` evaluates to a minted constructor; async-generator
  // methods refuse by their `FunctionExpr` flavor.
  ClassDecl: "supported",
  ClassField: "supported",
  ClassMethod: "supported",
  ClassConstructor: "supported",
  Super: "supported",
  // A fresh realm `RegExp` per evaluation.
  RegexLit: "supported",
  // Destructuring assignment: each leaf writes as a plain `=` does (`assignPattern`).
  AssignArrayPattern: "supported",
  AssignObjectPattern: "supported",
  AssignPatternProp: "supported",
  AssignDefault: "supported",
  AssignRest: "supported",
  // Each top-level `EnumDecl` evaluates to the object TypeScript emits, reverse mappings included.
  EnumDecl: "supported",
  EnumMember: "supported",
  // Erased, as a type alias: the relaxed evaluator skips it.
  GlobalAugmentation: "supported",
  AmbientVar: "supported",
  // Each class evaluation has its own private names; a computed key evaluates once, at definition.
  PrivateMember: "supported",
  ClassComputedField: "supported",
  ClassComputedMethod: "supported",
  // Erased: the class evaluator and the module walk skip them.
  ClassMethodOverload: "supported",
  FuncOverload: "supported",
});

const RELAXED_PROFILE_KEYS = Object.freeze([
  "activationResources",
  "crossing",
  "externalCallAbi",
  "id",
  "interpreterAbi",
  "invocationResources",
  "liveValueAbi",
  "projection",
]);
const METERED_RESOURCE_KEYS = Object.freeze(["allocation", "deadlineMs", "fuel", "nfMetering"]);

/** Ref expressions the relaxed evaluator applies or assigns; others refuse at render. */
const REF_EXPRESSION_KINDS: ReadonlySet<string> = new Set([
  "Ident",
  "Member",
  "Index",
  "PropRead",
  "Arrow",
  "FunctionExpr",
  "ArrayLit",
  "Call",
]);

/** The typed repair for a client query whose live-refresh wrapper is not the direct exact import. */
const LIVE_REFRESH_IMPORT_REPLACEMENT = "import-with-live-refresh-from-reactive-data";
/** The typed repair for a client action whose optimism wrapper is not the direct exact import. */
const OPTIMISM_IMPORT_REPLACEMENT = "import-with-optimism-from-reactive-data";

function meteredResourceSnapshot(value: unknown): MeteredResourcePosture | undefined {
  const snapshot = ownDataSnapshot(value, METERED_RESOURCE_KEYS);
  if (
    snapshot === undefined ||
    !Number.isSafeInteger(snapshot.fuel) ||
    (snapshot.fuel as number) < 0 ||
    !Number.isSafeInteger(snapshot.allocation) ||
    (snapshot.allocation as number) < 0 ||
    !Number.isSafeInteger(snapshot.deadlineMs) ||
    (snapshot.deadlineMs as number) < 0 ||
    snapshot.nfMetering !== "deterministic"
  ) {
    return undefined;
  }
  return Object.freeze({
    fuel: snapshot.fuel,
    allocation: snapshot.allocation,
    deadlineMs: snapshot.deadlineMs,
    nfMetering: snapshot.nfMetering,
  }) as MeteredResourcePosture;
}

function validateRelaxedProfile(
  value: unknown,
  diagnostics: NfDiagnostic[],
): RelaxedNfExecutionProfile | undefined {
  const snapshot = ownDataSnapshot(value, RELAXED_PROFILE_KEYS);
  if (snapshot === undefined) {
    diagnostics.push(profileDescriptorDiagnostic());
    return undefined;
  }
  const activationResources = meteredResourceSnapshot(snapshot.activationResources);
  const invocationResources = meteredResourceSnapshot(snapshot.invocationResources);
  const profile = Object.freeze({
    id: snapshot.id,
    projection: snapshot.projection,
    interpreterAbi: snapshot.interpreterAbi,
    crossing: snapshot.crossing,
    externalCallAbi: snapshot.externalCallAbi,
    liveValueAbi: snapshot.liveValueAbi,
    activationResources,
    invocationResources,
  }) as RelaxedNfExecutionProfile;
  // A profile id is accepted exactly when it names an ambient table set.
  if (
    typeof profile.id !== "string" ||
    !Object.hasOwn(RELAXED_AMBIENT_TABLES, profile.id) ||
    (profile.projection !== "client" && profile.projection !== "server") ||
    profile.crossing !== "relaxed"
  ) {
    diagnostics.push(qualificationDiagnostic("unsupported-profile"));
  }
  if (
    profile.interpreterAbi !== "interpreter/1" ||
    profile.externalCallAbi !== "linked-call/1" ||
    profile.liveValueAbi !== "live-value/1" ||
    activationResources === undefined ||
    invocationResources === undefined
  ) {
    diagnostics.push(profileDescriptorDiagnostic());
  }
  return profile;
}

/**
 * An `import()` namespace lists every export of its target, so a target that declares a name the
 * other host owns (a `"use server"` function, which this projection's unit withholds) refuses
 * `unsupported-construct` `DynamicImport` with `replacement: "use-static-import"`: a static import
 * links such an export across hosts. So does a strict target (`profile: "strict"`): only a relaxed
 * module has a namespace.
 */
function validateDynamicImportTargets(
  view: NfRecordView,
  projections: NfProjections,
  profileOf: (path: string) => InterpreterProfile | undefined,
  diagnostics: NfDiagnostic[],
): void {
  const projection = view.partition.projection;
  const named = new Set<string>();
  for (const module of view.modules)
    for (const row of module.dynamicImports ?? []) named.add(row.modulePath);
  if (named.size === 0) return;
  const owners = new Map<string, Set<string>>();
  for (const owner of projections.owners) {
    if (!named.has(owner.modulePath)) continue;
    const key = bindingKey(owner.modulePath, owner.localName);
    const hosts = owners.get(key) ?? new Set<string>();
    hosts.add(owner.projection);
    owners.set(key, hosts);
  }
  const elsewhere = new Map<string, string>();
  for (const owner of projections.owners) {
    if (owners.get(bindingKey(owner.modulePath, owner.localName))?.has(projection) === false)
      if (!elsewhere.has(owner.modulePath)) elsewhere.set(owner.modulePath, owner.localName);
  }
  for (const module of view.modules)
    for (const row of module.dynamicImports ?? []) {
      if (profileOf(row.modulePath) === "strict") {
        diagnostics.push(
          qualificationDiagnostic("unsupported-construct", module.path, undefined, {
            kind: "DynamicImport",
            replacement: "use-static-import",
            specifier: row.specifier,
            profile: "strict",
          }),
        );
        continue;
      }
      const binding = elsewhere.get(row.modulePath);
      if (binding === undefined) continue;
      diagnostics.push(
        qualificationDiagnostic("unsupported-construct", module.path, undefined, {
          kind: "DynamicImport",
          replacement: "use-static-import",
          specifier: row.specifier,
          binding,
        }),
      );
    }
}

/**
 * Declaration-grain ownership against the caller's projections over the record's whole source
 * module set, so client and server partitions derive from the same input and cannot both own a
 * cell. The partition's `ownedModules` (the view's modules) are exactly the program modules
 * (`sourceOwnership`); per module, every owned declaration belongs to this projection (a client
 * projection owning a `"use server"` function would run its body in the browser) and every
 * declaration derived for this projection is owned (an omitted declaration would silently never
 * run) (`moduleOwnershipRefusals`, checked only when every source module is owned); cross-host rows
 * appear only on the client projection and equal the derived rows, entry ids included
 * (`validateCrossHostLinks`); the pair's server partition id is checked by the assembly step.
 *
 * The derivation's own refusal (shared declarations) is the caller's: it has no projections.
 */
function sourceOwnership(
  pieces: ReadonlyMap<string, NfViewUnitPieces>,
  sourcePaths: readonly string[],
): SourceOwnership {
  const refusals: NfDiagnostic[] = [];
  const programModules = new Set(sourcePaths);
  let gap = false;
  for (const modulePath of programModules) {
    if (pieces.has(modulePath)) continue;
    gap = true;
    refusals.push(
      qualificationDiagnostic("ownership-gap", modulePath, undefined, { binding: modulePath }),
    );
  }
  for (const modulePath of pieces.keys()) {
    if (programModules.has(modulePath)) continue;
    refusals.push(
      qualificationDiagnostic("mixed-module-ownership", modulePath, undefined, {
        binding: modulePath,
      }),
    );
  }
  return Object.freeze({ refusals: Object.freeze(refusals), gap });
}

/** `sourceOwnership`'s refusals; `gap`: a source module is not owned, so no module is checked. */
interface SourceOwnership {
  readonly refusals: readonly NfDiagnostic[];
  readonly gap: boolean;
}

/** One module's owned rows against its projection rows (see `sourceOwnership`). */
function moduleOwnershipRefusals(
  owned: readonly PartitionManifest["owned"][number][],
  rows: NfModuleProjectionRows | undefined,
  projection: "client" | "server",
): readonly NfDiagnostic[] {
  const owners = new Map<string, Set<string>>();
  for (const owner of rows?.owners ?? []) {
    const key = bindingKey(owner.modulePath, owner.localName);
    const projections = owners.get(key) ?? new Set<string>();
    projections.add(owner.projection);
    owners.set(key, projections);
  }
  const diagnostics: NfDiagnostic[] = [];
  const ownedKeys = new Set<string>();
  for (const row of owned) {
    ownedKeys.add(bindingKey(row.modulePath, row.localName));
    const owner = owners.get(bindingKey(row.modulePath, row.localName));
    if (owner === undefined || owner.has(projection)) continue;
    diagnostics.push(
      qualificationDiagnostic("unsupported-projection", row.modulePath, row.localName, {
        binding: row.localName,
        projection,
        tier: [...owner][0],
      }),
    );
  }
  for (const owner of rows?.owners ?? []) {
    if (
      owner.projection !== projection ||
      ownedKeys.has(bindingKey(owner.modulePath, owner.localName))
    )
      continue;
    diagnostics.push(
      qualificationDiagnostic("ownership-gap", owner.modulePath, owner.localName, {
        binding: owner.localName,
        projection,
      }),
    );
  }
  return diagnostics.length === 0 ? NO_DIAGNOSTICS : Object.freeze(diagnostics);
}

const NO_DIAGNOSTICS: readonly NfDiagnostic[] = Object.freeze([]);

function validateCrossHostLinks(
  view: NfRecordView,
  projection: "client" | "server",
  projections: NfProjections,
  diagnostics: NfDiagnostic[],
): void {
  const links = view.partition.crossHostLinks ?? [];
  if (links.length === 0) return;
  const expected = new Map(
    (projection === "client" ? projections.crossHostLinks : []).map((link) => [
      link.localSlot,
      link,
    ]),
  );
  for (const link of links) {
    const canonical = expected.get(link.localSlot);
    if (
      canonical !== undefined &&
      canonical.importingModulePath === link.importingModulePath &&
      canonical.localName === link.localName &&
      canonical.serverModulePath === link.serverModulePath &&
      canonical.serverLocalName === link.serverLocalName &&
      canonical.entryId === link.entryId
    ) {
      continue;
    }
    diagnostics.push(
      qualificationDiagnostic(
        "unsupported-external-binding",
        link.importingModulePath,
        link.localName,
        {
          binding: link.localName,
          kind: "cross-host",
          projection,
        },
      ),
    );
  }
}

/**
 * Syntax markers the relaxed evaluator refuses: async generators. It evaluates
 * `async` functions and arrows, including an async `"use server"` root
 * ([name, server, async]), which returns a native Promise to every caller, sync
 * generators, and `for await`, which normalization admits only in an async
 * body; `await` and `yield` positions are checked by `awaitPositionsOf`.
 */
function compiledOnlyFlavorOf(node: NormNode): string | undefined {
  if (FuncDecl.is(node)) {
    if (FuncDecl.serverTier(node)) return undefined;
    const flavor = FuncDecl.flavor(node);
    return flavor === ASYNC_GENERATOR_ATOM ? flavor : undefined;
  }
  if (InlineServerFunction.is(node)) {
    return InlineServerFunction.async(node) ? ASYNC_ATOM : undefined;
  }
  if (FunctionExpr.is(node)) {
    const flavor = FunctionExpr.flavor(node);
    if (flavor === ASYNC_GENERATOR_ATOM) return flavor;
  }
  return undefined;
}

/** A sync generator function node: its call runs no body code (`executeCallable`). */
function isGeneratorFunctionNode(node: NormNode): boolean {
  if (FuncDecl.is(node))
    return !FuncDecl.serverTier(node) && FuncDecl.flavor(node) === GENERATOR_ATOM;
  return FunctionExpr.is(node) && FunctionExpr.flavor(node) === GENERATOR_ATOM;
}

/** Nodes whose body is its own function: the nearest one owns an `await` below it. */
const AWAIT_FUNCTION_KINDS: ReadonlySet<NormKind> = new Set<NormKind>([
  "Arrow",
  "FunctionExpr",
  "FuncDecl",
  "ComponentDecl",
  "InlineServerCallableDecl",
  "InlineServerFunction",
]);

/**
 * An `await` owner the relaxed evaluator runs as an async body. Neither inline server form is
 * evaluated here: a linked view replaces each inline site with a reference and a site
 * left refuses as `unsupported-server-form`, so its `await` refuses as outside an async function too.
 */
function isAsyncFunctionNode(node: NormNode): boolean {
  switch (node.kind) {
    case "FuncDecl":
      return FuncDecl.flavor(node) === ASYNC_ATOM;
    case "Arrow":
      return Arrow.async(node);
    case "FunctionExpr":
      return FunctionExpr.flavor(node) === ASYNC_ATOM;
    default:
      return false;
  }
}

/** Statement slots evaluated by the program continuation path. */
function isAwaitStatementPosition(anchor: NormNode, index: number): boolean {
  switch (anchor.kind) {
    case "VarDecl":
      return index === VarDecl.slots.init;
    case "ExprStmt":
      return index === ExprStmt.slots.expression;
    case "Return":
      return index === Return.slots.value;
    case "Throw":
      return index === Throw.slots.value;
    case "If":
      return index === If.slots.test;
    case "While":
      return index === While.slots.test;
    case "ForOf":
      return index === ForOf.slots.iterable;
    case "For":
      return For.is(anchor) && index < For.bodySlot(anchor);
    case "Arrow":
      return index === Arrow.slots.body && Arrow.async(anchor);
    default:
      return false;
  }
}

/**
 * Expression edges traversed by evalExprAsync. A `new` callee, an update target, a `switch`
 * discriminant or `case` test, a pattern default and JSX stay synchronous.
 */
function isAwaitExpressionPosition(anchor: NormNode, index: number): boolean {
  // Method properties are split from `Prop`/`ComputedProp`: a method's only child is a
  // FunctionExpr (never an Await), and a computed method's key stays resumable like a computed key.
  if (MethodProp.is(anchor)) return index === MethodProp.slots.method;
  if (ComputedMethodProp.is(anchor)) return true;
  // `expr as T` and `expr!` (split kinds of `AsExpr`) both evaluate their one operand.
  if (AsExpr.is(anchor)) return index === AsExpr.slots.operand;
  if (NonNull.is(anchor)) return index === NonNull.slots.operand;
  switch (anchor.kind) {
    case "Await":
      return index === Await.slots.operand;
    case "Unary":
      return index === Unary.slots.operand;
    case "Member":
      return index === Member.slots.object;
    case "PrivateMember":
      return index === PrivateMember.slots.object;
    case "Prop":
      return index === Prop.slots.value;
    case "Spread":
      return index === Spread.slots.value;
    case "Call":
      // The type-argument field is not evaluated.
      return (
        Call.is(anchor) &&
        (index === Call.slots.callee ||
          (index >= Call.argSlot(anchor, 0) && index < Call.argSlot(anchor, Call.argCount(anchor))))
      );
    case "Index":
    case "Binary":
    case "Logical":
    case "Cond":
    case "TemplateLit":
    case "ObjectLit":
    case "ComputedProp":
    case "ArrayLit":
      return true;
    case "New":
      // A `new` callee stays refused; its arguments resume as a call's do.
      return New.is(anchor) && index >= New.argSlot(anchor, 0);
    case "OptionalChain":
      return true;
    case "ChainIndex":
      return index === ChainIndex.slots.index;
    case "ChainCall":
      return ChainCall.is(anchor) && index >= ChainCall.argSlot(anchor, 0);
    case "Assign": {
      // The assigned value of a binding or property target; the target itself stays refused.
      const target = Assign.target(anchor);
      return (
        index === Assign.slots.value &&
        (Ident.is(target) ||
          Member.is(target) ||
          PrivateMember.is(target) ||
          Index.is(target) ||
          PropRead.is(target))
      );
    }
    default:
      return false;
  }
}

/** The typed repairs for a refused `await` position. */
const AWAIT_HOIST_REPLACEMENT = "hoist-await-into-const";
const AWAIT_ASYNC_REPLACEMENT = "await-inside-async-function";
/** The typed repair for a `yield` outside statement level. */
const YIELD_HOIST_REPLACEMENT = "hoist-yield-into-const";

/**
 * The statement levels a generator body runs a `yield` or `yield*` at (`yieldAsync`): `yield v;`,
 * `const x = yield v;` (any target), `x = yield v;` to an identifier, and `return yield v;`, each
 * also under type-only wrappers (`isTypeOnlyOperand`). `parent` holds the `Yield` (or its outermost
 * wrapper) at `index`; `grandparent` holds `parent` at `parentIndex`.
 */
function isStatementYield(
  parent: NormNode | undefined,
  index: number | undefined,
  grandparent: NormNode | undefined,
  parentIndex: number | undefined,
): boolean {
  if (parent === undefined) return false;
  if (ExprStmt.is(parent)) return index === ExprStmt.slots.expression;
  if (VarDecl.is(parent)) return index === VarDecl.slots.init;
  if (Return.is(parent)) return index === Return.slots.value;
  return (
    Assign.is(parent) &&
    index === Assign.slots.value &&
    Assign.op(parent) === "=" &&
    Ident.is(Assign.target(parent)) &&
    grandparent !== undefined &&
    ExprStmt.is(grandparent) &&
    parentIndex === ExprStmt.slots.expression
  );
}

/** Whether `parent` holds its child at `index` as the operand of a type-only `as` or `!`. */
function isTypeOnlyOperand(parent: NormNode, index: number): boolean {
  return (
    (AsExpr.is(parent) && index === AsExpr.slots.operand) ||
    (NonNull.is(parent) && index === NonNull.slots.operand)
  );
}

/**
 * Every ancestor edge between an Await and its statement must be resumable.
 * This preserves typed preactivation refusal for synchronous-only expression
 * contexts instead of admitting an Await that fails later during execution. A
 * `yield` runs only at statement level (`isStatementYield`); any other position
 * refuses `yield-position`.
 */
function awaitPositionsOf(view: ModuleQualificationView, diagnostics: NfDiagnostic[]): void {
  const refuse = (node: NormNode, kind: string, replacement: string): void => {
    diagnostics.push(
      qualificationDiagnostic("unsupported-construct", view.path, undefined, {
        kind,
        replacement,
        nodeId: node.id,
      }),
    );
  };
  const ancestors: NormNode[] = [];
  const indices: number[] = [];
  const visit = (node: NormNode): void => {
    if (node.kind === "Yield") {
      // Type-only wrappers (`(yield v) as T`, `(yield v)!`) run nothing: the position is theirs.
      let at = ancestors.length - 1;
      while (at >= 0 && isTypeOnlyOperand(ancestors[at]!, indices[at]!)) at -= 1;
      if (!isStatementYield(ancestors[at], indices[at], ancestors[at - 1], indices[at - 1]))
        refuse(node, "yield-position", YIELD_HOIST_REPLACEMENT);
    }
    if (node.kind === "Await") {
      let level = ancestors.length - 1;
      while (level >= 0 && isAwaitExpressionPosition(ancestors[level]!, indices[level]!))
        level -= 1;
      let owner: NormNode | undefined;
      for (let at = ancestors.length - 1; at >= 0; at -= 1) {
        if (AWAIT_FUNCTION_KINDS.has(ancestors[at]!.kind)) {
          owner = ancestors[at];
          break;
        }
      }
      if (owner === undefined || !isAsyncFunctionNode(owner)) {
        refuse(node, "await-outside-async", AWAIT_ASYNC_REPLACEMENT);
      } else if (level < 0 || !isAwaitStatementPosition(ancestors[level]!, indices[level]!)) {
        refuse(node, "await-position", AWAIT_HOIST_REPLACEMENT);
      }
    }
    // Runtime analysis: an `await` never lies below a type edge.
    ancestors.push(node);
    for (let index = 0; index < childCount(node); index += 1) {
      if (!isRuntimeChild(node, index)) continue;
      indices.push(index);
      visit(childAt(node, index));
      indices.pop();
    }
    ancestors.pop();
  };
  for (const root of view.body) visit(root);
}

function isIntrinsicElement(node: NormNode): boolean {
  return Element.is(node) && !isJsxComponentTag(Element.tag(node));
}

/**
 * Intrinsic content attributes the browser adapter does not lower
 * (`elementSpec` in `@karst/client-runtime`, which keeps the same checks as
 * guards). Without a spread, the installed compiler lowers a `children`
 * attribute as content, and it drops `textContent` when the element has JSX
 * children. The adapter supports neither, so both refuse before activation:
 * - `children-attribute`: `<div children={x} />`; replacement
 *   `move-children-into-content` (`<div>{x}</div>`).
 * - `text-content-with-children`: `<div textContent={t}>child</div>`, static or
 *   dynamic; replacement `remove-text-content` (the compiled element renders
 *   only its children).
 * With a spread the adapter hands every attribute to `spread` unchanged.
 */
function validateIntrinsicContentAttrs(
  element: NormNode & { readonly kind: "Element" },
  construct: (node: NormNode, kind: string, detail?: Readonly<Record<string, unknown>>) => void,
): void {
  const attrs = Element.attrs(element);
  if (attrs.some((child) => child.kind === "SpreadAttr")) return;
  const hasContent = Element.contentChildCount(element) > 0;
  for (const child of attrs) {
    if (!Attr.is(child)) continue;
    const name = Attr.name(child);
    if (name === "children") {
      construct(child, "children-attribute", { replacement: "move-children-into-content" });
    } else if (name === "textContent" && hasContent) {
      construct(child, "text-content-with-children", { replacement: "remove-text-content" });
    }
  }
}

/**
 * Whether `local` is a direct import of `karst/reactive-data#<exported>`: the wrappers the
 * relaxed binding table admits around a client Router declaration (`relaxed-live/v1`),
 * `withLiveRefresh` around a query and `withOptimism` around a module-level
 * action. Host qualification then requires its exact installed binding row. Any other wrapper
 * provenance (a local alias, a barrel re-export) refuses as `unsupported-server-form` with
 * `replacement: "import-with-live-refresh-from-reactive-data"` or
 * `"import-with-optimism-from-reactive-data"`.
 */
function exactReactiveDataImport(
  view: ModuleQualificationView,
  local: string,
  exported: string,
): boolean {
  return (
    view.file?.imports.some(
      (binding) =>
        binding.local === local &&
        binding.specifier === REACTIVE_DATA_SPECIFIER &&
        binding.imported === exported,
    ) === true
  );
}
const REACTIVE_DATA_SPECIFIER = "karst/reactive-data";

/**
 * Kind posture plus the relaxed evaluator's decidable position refusals that
 * NF validation admits (`interp.ts` relaxed branches): a Fragment as an
 * intrinsic element's child (which the installed compiler also refuses), a
 * ref expression it can neither
 * apply nor assign, and a JSX condition whose compiled form nests a second
 * memo (`relaxedJsxConditionRefusal`, the classifier the evaluator itself
 * uses). Its other position refusals (a `PropRead` outside
 * a component body or template row binder, `ComponentParams` or
 * `ComponentPropsParam` outside the `ComponentDecl` params field, a Fragment
 * statement) are refused at least as strictly
 * by NF validation during admission, so they never reach qualification.
 */
function relaxedSyntaxOf(
  view: ModuleQualificationView,
  program: boolean,
  diagnostics: NfDiagnostic[],
): void {
  const file = view.file;
  if (file === undefined) return; // mixed-module-ownership is reported elsewhere
  const moduleNode = file.module;
  const construct = (
    node: NormNode,
    kind: string,
    detail: Readonly<Record<string, unknown>> = {},
  ) => {
    diagnostics.push(
      qualificationDiagnostic("unsupported-construct", view.path, undefined, {
        kind,
        ...detail,
        nodeId: node.id,
      }),
    );
  };
  /** Component bodies met so far: their direct statements may declare a Router query. */
  const componentBodies = new Set<NormNode>();
  /** The nodes above the visited one, each with the child index taken, from a statement down. */
  const ancestors: (readonly [NormNode, number])[] = [];
  const isNamespaceImport = (name: string): boolean =>
    namespaceImportBelow(name, file.imports, ancestors);
  const visit = (node: NormNode, parent: NormNode, context: JsxPropContext): void => {
    const posture = RELAXED_KIND_POSTURE[node.kind];
    if (posture === "unsupported-construct") construct(node, node.kind);
    // A core action is Solid's own `const name = action(fn)` on the client, wherever NF places it
    // (module level or a component body): no Karst binding, wrapper or census row names it. The
    // server keeps the refusal, so a server image never runs an action body (the server module
    // omits module-level and component ones).
    const coreAction = node.kind === "CoreActionDecl";
    const native = coreAction ? null : nativeDataDeclarationParts(node);
    // A client native declaration at module level (an action may be wrapped in `withOptimism`),
    // or a server-sourced Router query directly in a component body; the census refuses
    // a source or key that reads a component local. On the server a module-level Router query is
    // admitted as its key-only host value (`key`/`keyFor`, never executed; `shared-server-instance.ts`).
    const admittedQuery =
      native !== null &&
      (view.projection === "client"
        ? parent.kind === "Module" ||
          (componentBodies.has(parent) && RouterServerQueryDecl.is(node))
        : parent.kind === "Module" &&
          (RouterServerQueryDecl.is(node) || RouterClientQueryDecl.is(node)));
    // Only the wrapper's provenance refuses: a local alias or a re-export of the wrapper.
    const liveRefreshProvenance =
      admittedQuery &&
      native.liveRefreshLocal !== undefined &&
      !exactReactiveDataImport(view, native.liveRefreshLocal, "withLiveRefresh");
    const optimismProvenance =
      admittedQuery &&
      native.optimismLocal !== undefined &&
      !exactReactiveDataImport(view, native.optimismLocal, "withOptimism");
    // Only an application client binds an action's managed dispatch (its unit's `actions` rows); a
    // program's optimism would never see the action, so it keeps the default refusal.
    if (native?.optimismLocal !== undefined && program) {
      diagnostics.push(
        serverFormDiagnostic(
          view.path,
          node,
          parent.kind === "Module" ? declarationLocalNames(node)[0] : undefined,
        ),
      );
    } else if (
      posture === "unsupported-server-form" &&
      !(coreAction && view.projection === "client") &&
      (!admittedQuery || liveRefreshProvenance || optimismProvenance)
    ) {
      diagnostics.push(
        serverFormDiagnostic(
          view.path,
          node,
          parent.kind === "Module" ? declarationLocalNames(node)[0] : undefined,
          liveRefreshProvenance
            ? LIVE_REFRESH_IMPORT_REPLACEMENT
            : optimismProvenance
              ? OPTIMISM_IMPORT_REPLACEMENT
              : // An application client binds a Router action only at module scope.
                !program &&
                  view.projection === "client" &&
                  parent.kind !== "Module" &&
                  (RouterServerActionDecl.is(node) || RouterClientActionDecl.is(node))
                ? MODULE_SCOPE_ACTION_REPLACEMENT
                : SERVER_FORM_REPLACEMENT,
        ),
      );
    }
    const flavor = compiledOnlyFlavorOf(node);
    if (flavor !== undefined) construct(node, node.kind, { flavor });

    switch (node.kind) {
      case "Fragment":
        // The installed compiler refuses this too ("Fragments can only be
        // used top level in JSX"): list the children in the parent instead.
        if (isIntrinsicElement(parent)) {
          construct(node, "fragment-intrinsic-child", { replacement: "inline-fragment-children" });
        }
        break;
      case "Element": {
        if (!Element.is(node)) break;
        if (isIntrinsicElement(node)) validateIntrinsicContentAttrs(node, construct);
        const refWire = Element.ref(node);
        for (const child of [...Element.attrs(node), ...(refWire === undefined ? [] : [refWire])]) {
          const ref = RefWire.is(child)
            ? RefWire.target(child)
            : Attr.is(child) && Attr.name(child) === "ref"
              ? Attr.value(child)
              : undefined;
          if (ref !== undefined && !REF_EXPRESSION_KINDS.has(ref.kind)) {
            construct(ref, "ref-expression", { expression: ref.kind });
          }
        }
        break;
      }
      default:
        break;
    }
    const propReadIsMember: PropReadIsMember = (read) => {
      if (!PropRead.is(read)) throw new TypeError(`expected a PropRead, got ${read.kind}`);
      return (
        PropRead.pathSegmentCount(read) > 0 ||
        (!context.templateRoots.has(PropRead.root(read)) && context.annotated)
      );
    };
    // A condition position is an attribute value or content child of `node`, below no scope of
    // its own: the ancestors resolve its names.
    for (const [expression, position] of conditionPositions(node)) {
      const refusal = relaxedJsxConditionRefusal(
        expression,
        position,
        propReadIsMember,
        isNamespaceImport,
      );
      if (refusal !== undefined) construct(refusal.node, refusal.refusal);
    }

    if (ComponentDecl.is(node)) componentBodies.add(ComponentDecl.body(node));
    const childContext = ComponentDecl.is(node)
      ? { annotated: componentPropsAnnotated(node), templateRoots: context.templateRoots }
      : context;
    const template = isTemplateControl(node);
    // Runtime analysis: syntax refusals concern evaluated code, never type subtrees.
    for (let index = 0; index < childCount(node); index += 1) {
      if (!isRuntimeChild(node, index)) continue;
      const child = childAt(node, index);
      ancestors.push([node, index]);
      if (template && Arrow.is(child)) {
        const templateRoots = new Set(childContext.templateRoots);
        for (const name of paramListBindingNames(Arrow.params(child))) templateRoots.add(name);
        visit(child, node, { annotated: childContext.annotated, templateRoots });
      } else {
        visit(child, node, childContext);
      }
      ancestors.pop();
    }
  };
  for (const root of view.body) {
    visit(root, moduleNode, { annotated: true, templateRoots: new Set() });
  }
}

/**
 * JSX positions where the installed compiler's `evaluate()` confidence and
 * the relaxed evaluator would disagree (`jsx-confidence.ts`), refused with a
 * typed repair.
 */
function jsxConfidenceOf(view: ModuleQualificationView, diagnostics: NfDiagnostic[]): void {
  const file = view.file;
  if (file === undefined) return; // mixed-module-ownership is reported elsewhere
  const owned = new Set(view.body.map((statement) => statement.id));
  const statements = moduleStatements(file.module);
  const refusals = jsxConfidenceRefusals(file.module, file.imports, (index) =>
    owned.has(statements[index]!.id),
  );
  for (const refusal of refusals) {
    diagnostics.push(
      qualificationDiagnostic("unsupported-construct", view.path, undefined, {
        kind: refusal.kind,
        binding: refusal.binding,
        replacement: refusal.replacement,
        nodeId: refusal.node.id,
      }),
    );
  }
}

/**
 * How the evaluator spells a root `PropRead` (`propReadIsMember` in
 * `interp.ts`): a template row binder is a bare local; otherwise a `props: T`
 * component (or one without params) reads members and a destructured one reads
 * locals.
 */
interface JsxPropContext {
  readonly annotated: boolean;
  readonly templateRoots: ReadonlySet<string>;
}

function componentPropsAnnotated(
  component: NormNode & { readonly kind: "ComponentDecl" },
): boolean {
  const params = ComponentDecl.params(component);
  return params === undefined || ComponentPropsParam.is(params);
}

/** `<For>`-style platform controls whose Arrow children are row templates. */
function isTemplateControl(node: NormNode): boolean {
  if (!Element.is(node)) return false;
  const tag = Element.tag(node);
  return isJsxComponentTag(tag) && platformSlotOf(tag, "children")?.kind === "template";
}

/**
 * The JSX positions the relaxed evaluator classifies with a condition memo
 * (`evalRelaxedElement`, `evalRelaxedFragment`): intrinsic element holes,
 * component props and children, and fragment holes. Intrinsic attributes and
 * spreads never memoize a condition; nested elements are classified at their
 * own node.
 */
function conditionPositions(node: NormNode): readonly (readonly [NormNode, RelaxedJsxPosition])[] {
  const positions: (readonly [NormNode, RelaxedJsxPosition])[] = [];
  if (Fragment.is(node)) {
    for (const child of Fragment.content(node)) {
      if (child.kind === "JsxText" || child.kind === "Element" || child.kind === "Fragment")
        continue;
      positions.push([child, "fragment-child"]);
    }
    return positions;
  }
  if (!Element.is(node)) return positions;
  const intrinsic = isIntrinsicElement(node);
  const hasContent = Element.contentChildCount(node) > 0;
  const template = isTemplateControl(node);
  for (const child of Element.attrs(node)) {
    if (!Attr.is(child) || intrinsic) continue;
    const name = Attr.name(child);
    if (name !== "ref" && !(hasContent && name === "children")) {
      positions.push([Attr.value(child), "component"]);
    }
  }
  for (const child of Element.content(node)) {
    switch (child.kind) {
      case "JsxText":
        break;
      case "Element":
      case "Fragment":
        if (!intrinsic) positions.push([child, "component"]);
        break;
      default:
        if (!(template && child.kind === "Arrow")) {
          positions.push([child, intrinsic ? "element-child" : "component"]);
        }
    }
  }
  return positions;
}

function crossHostLocals(view: NfRecordView): ReadonlySet<string> {
  return new Set(
    (view.partition.crossHostLinks ?? []).map((link) =>
      bindingKey(link.importingModulePath, link.localName),
    ),
  );
}

/**
 * External links must cover every reference, including component tags.
 * A record linked without `jsxTagReferences` leaves a
 * tag root unbound; refuse it here instead of failing at render.
 */
function componentTagBindingsOf(view: ModuleQualificationView, diagnostics: NfDiagnostic[]): void {
  for (const root of view.body) {
    const synthetic: NormNode = { kind: "Module", atoms: [], children: [root], id: root.id };
    walkLexicalScopes(synthetic, (node, _bound, _top, _ancestors, boundBelowRoot) => {
      const tag = Element.is(node) ? Element.tag(node) : undefined;
      if (tag === undefined || !isJsxComponentTag(tag)) return;
      const head = tag.split(".")[0]!;
      if (boundBelowRoot(head) || view.bound.has(head) || view.crossHost.has(head)) return;
      diagnostics.push(
        qualificationDiagnostic("missing-binding", view.path, head, {
          binding: head,
          kind: "component-tag",
          nodeId: node.id,
        }),
      );
    });
  }
}

/** The typed repair for a free reference outside the ambient table. */
const UNKNOWN_GLOBAL_REPLACEMENT = "declare-or-import-binding";

/**
 * Free identifiers against the projection's exact ambient table.
 * The program linker leaves an undeclared, unimported
 * name unbound; here it must be a table row or it refuses
 * (`unknown-global`), so runtime lookup never needs a process-global
 * fallback. On the server, `globalThis.x` and `globalThis["x"]` name row `x`
 * the same way (its `globalThis` is the table, so any other key would read
 * `undefined` where native code reads the realm's global). The client's
 * `globalThis` is a host row, like `window`. Uses of a row that the evaluator
 * refuses refuse here as `unsupported-construct`:
 * - `ambient-assignment`: assigning a row (rows are read-only bindings), or
 *   writing a member of an interpreter row or of the server's `globalThis`
 *   (`globalThis.x = 1`), or writing anywhere below a frozen-data row
 *   (`process.env.X = "1"`). Host rows are live objects and writable.
 *   Destructuring assignment targets never reach here: normalization refuses
 *   them (KST_UNSUPPORTED_SOURCE_FORM).
 * - `ambient-constructor`: `new` on an interpreter row, frozen data or the
 *   server's `globalThis` (`new NaN()`), or on a member of frozen data. Host
 *   rows construct natively.
 * - `uncallable-ambient`: calling an interpreter row (`NaN()`), the server's
 *   `globalThis`, frozen data, or a member of
 *   frozen data: `process` has no methods (`process.getBuiltinModule()`).
 * A callee spelled `globalThis.X` is checked as row `X`. Component tag roots
 * are checked by `validateComponentTagBindings`.
 */
function relaxedAmbientReferencesOf(
  view: ModuleQualificationView,
  profileId: string,
  diagnostics: NfDiagnostic[],
): void {
  const projection = view.projection;
  const table = relaxedAmbientTable(profileId, projection);
  if (table === undefined) return; // unsupported-profile is reported by validateRelaxedProfile
  const ambient = relaxedAmbientRowsByName(table);
  const unbound = (name: string): boolean => !view.bound.has(name) && !view.crossHost.has(name);
  for (const root of view.body) {
    // A client inline site's body is server code: the unit binds none of its names, and the site
    // itself is refused (`unsupported-server-form`).
    for (const name of freeModuleReferences(root, false, projection === "client")) {
      if (!unbound(name) || ambient.has(name)) continue;
      diagnostics.push(
        qualificationDiagnostic("unknown-global", view.path, name, {
          binding: name,
          projection,
          replacement: UNKNOWN_GLOBAL_REPLACEMENT,
        }),
      );
    }
    const synthetic: NormNode = { kind: "Module", atoms: [], children: [root], id: root.id };
    walkLexicalScopes(synthetic, (node, _bound, _top, _ancestors, boundBelowRoot) => {
      // `(globalThis as any).x` names the row as `globalThis.x` does: `as` and `!` evaluate their operand.
      const rowAt = (candidate: NormNode | undefined): RelaxedAmbientRow | undefined => {
        const operand = candidate === undefined ? undefined : unwrapAsExpr(candidate);
        const name = operand !== undefined && Ident.is(operand) ? Ident.name(operand) : undefined;
        return name === undefined || boundBelowRoot(name) || !unbound(name)
          ? undefined
          : ambient.get(name);
      };
      const refuse = (kind: string, row: RelaxedAmbientRow): void => {
        diagnostics.push(
          qualificationDiagnostic("unsupported-construct", view.path, row.name, {
            kind,
            binding: row.name,
            nodeId: node.id,
          }),
        );
      };
      // Server `globalThis.x` / `globalThis["x"]` names row `x`: its `globalThis` is the table.
      const globalKey = (candidate: NormNode | undefined): string | undefined => {
        if (candidate === undefined) return undefined;
        const object = Member.is(candidate)
          ? Member.object(candidate)
          : Index.is(candidate)
            ? Index.object(candidate)
            : undefined;
        if (object === undefined || rowAt(object)?.source !== "global-this") return undefined;
        if (Member.is(candidate)) return Member.name(candidate);
        return Index.is(candidate) ? stringLiteralValue(Index.index(candidate)) : undefined;
      };
      const calleeRow = (candidate: NormNode | undefined): RelaxedAmbientRow | undefined => {
        const key = globalKey(candidate);
        return rowAt(candidate) ?? (key === undefined ? undefined : ambient.get(key));
      };
      const objectOf = (candidate: NormNode): NormNode | undefined =>
        Member.is(candidate)
          ? Member.object(candidate)
          : Index.is(candidate)
            ? Index.object(candidate)
            : undefined;
      // The frozen-data row a member chain starts at (`process.env.X`, server `globalThis.process.env`).
      const frozenRootOf = (candidate: NormNode): RelaxedAmbientRow | undefined => {
        for (
          let current: NormNode | undefined = candidate;
          current !== undefined;
          current = objectOf(current)
        ) {
          const row = calleeRow(current);
          if (row !== undefined) return row.source === "frozen-data" ? row : undefined;
        }
        return undefined;
      };
      if (Assign.is(node) || Update.is(node)) {
        // Each reference the target, or a destructuring pattern's leaves, writes.
        for (const target of assignmentWrites(
          Assign.is(node) ? Assign.target(node) : Update.target(node),
        )) {
          const direct = rowAt(target);
          if (direct !== undefined) return refuse("ambient-assignment", direct);
          const frozen = frozenRootOf(target);
          if (frozen !== undefined) return refuse("ambient-assignment", frozen);
          const base = Member.is(target)
            ? rowAt(Member.object(target))
            : Index.is(target)
              ? rowAt(Index.object(target))
              : undefined;
          if (base !== undefined && base.source !== "host") refuse("ambient-assignment", base);
        }
        return;
      }
      // A member of frozen data called or constructed: none is a function the table grants.
      const frozenMemberOf = (callee: NormNode): RelaxedAmbientRow | undefined => {
        const object = objectOf(callee);
        const row = object === undefined ? undefined : calleeRow(object);
        return row?.source === "frozen-data" ? row : undefined;
      };
      const key = globalKey(node);
      if (key !== undefined && !ambient.has(key)) {
        diagnostics.push(
          qualificationDiagnostic("unknown-global", view.path, key, {
            binding: key,
            projection,
            replacement: UNKNOWN_GLOBAL_REPLACEMENT,
          }),
        );
      }
      if (New.is(node)) {
        const callee = calleeRow(New.callee(node)) ?? frozenMemberOf(New.callee(node));
        if (callee !== undefined && !isRelaxedAmbientConstructible(callee))
          refuse("ambient-constructor", callee);
        return;
      }
      // Split kind: CollectionDecl fails `Call.is` (it has no callee, so it never names an ambient row).
      if (Call.is(node)) {
        const callee = calleeRow(Call.callee(node)) ?? frozenMemberOf(Call.callee(node));
        if (callee !== undefined && !isRelaxedAmbientCallable(callee))
          refuse("uncallable-ambient", callee);
      }
    });
  }
}

// The value-level reference makes omission of a newly added kind observable in
// development even before the table-coverage test runs.
void KINDS;

/** The module initializer flags of the shared profile (both module profiles run relaxed initialization). */
function sharedInitializerFlags(view: NfRecordView): InitializerFlags {
  return {
    componentTagReads: true,
    crossHostLocals: crossHostLocals(view),
  };
}

/** What the profile-selection and per-profile module checks read of a profile or record header. */
type SharedProfileHeader = Pick<
  NfRecordProfileV1,
  "projection" | "sourceOwner" | "defaults" | "programProfile"
> & { readonly relaxed: Pick<RelaxedNfExecutionProfile, "id"> };

/**
 * The shared profile's module-local, host-independent checks of one module: directive and profile
 * selection, its ownership, and its module profile's syntax, construct, ambient, binding and tag
 * refusals. They read only the module's view and the profile header, so the issuer runs them once
 * per unit (`qualifyNfUnitAtIssuer`).
 * `exempt` (covered-fill coverage of this exact relaxed module NF) skips only the relaxed syntax, `await`,
 * JSX-confidence and ambient-reference checks.
 */
function sharedModuleChecks(
  view: ModuleQualificationView,
  header: SharedProfileHeader,
  moduleProfile: InterpreterProfile | undefined,
  exempt: boolean,
  diagnostics: NfDiagnostic[],
): void {
  if (moduleProfile === undefined) diagnostics.push(profileDescriptorDiagnostic(view.path));
  const directives: string[] = [];
  for (const statement of view.file === undefined ? [] : moduleStatements(view.file.module)) {
    const directive = ExprStmt.is(statement)
      ? stringLiteralValue(ExprStmt.expression(statement))
      : undefined;
    if (directive === undefined) break;
    directives.push(directive);
  }
  if (directives.includes("use strict-profile") && directives.includes("use relaxed")) {
    diagnostics.push(qualificationDiagnostic("conflicting-profile-directives", view.path));
  }
  const selected = resolveModuleExecutionSelection({
    sourceOwner: header.sourceOwner,
    defaults: header.defaults,
    ...(header.programProfile === null ? {} : { programProfile: header.programProfile }),
    directives: {
      forceNf: directives.includes("use interpreter"),
      forceEsm: directives.includes("use esm"),
      ...(directives.includes("use strict-profile")
        ? { interpreterProfile: "strict" as const }
        : directives.includes("use relaxed")
          ? { interpreterProfile: "relaxed" as const }
          : {}),
    },
  });
  if (!selected.ok) diagnostics.push(qualificationDiagnostic(selected.reason, view.path));
  // The module must be interpreted on the host this projection runs on.
  else if (
    selected.selection[header.projection] !== "interpreter" ||
    selected.selection.interpreterProfile !== moduleProfile
  ) {
    diagnostics.push(profileDescriptorDiagnostic(view.path));
  }
  moduleOwnershipOf(view, diagnostics);
  if (moduleProfile === "strict") {
    // Both hosts retain module headers. A strict server module's inert
    // directive header does not introduce strict client execution.
    const clientExecution = view.body.some(
      (node) => !(ExprStmt.is(node) && StrLit.is(ExprStmt.expression(node))),
    );
    if (header.projection === "client" && clientExecution)
      diagnostics.push(
        qualificationDiagnostic("unsupported-projection", view.path, undefined, {
          profile: "strict",
          projection: "client",
        }),
      );
    for (const root of view.body)
      walkNode(root, (node) => {
        if (node.kind === "Element" || node.kind === "ComponentDecl")
          diagnostics.push(
            qualificationDiagnostic("unsupported-construct", view.path, undefined, {
              profile: "strict",
              kind: node.kind,
              nodeId: node.id,
            }),
          );
        // Strict interpretation has no inline server form.
        if (InlineServerFunction.is(node)) diagnostics.push(serverFormDiagnostic(view.path, node));
      });
    kindsAndInputMutationOf(view.path, view.body, diagnostics);
    promiseContinuationCallsOf(view.path, view.body, diagnostics);
    // The declaration linker allows unbound ambient candidates; strict uses only deterministic stdlib.
    for (const root of view.body)
      for (const name of freeModuleReferences(root, false)) {
        if (view.bound.has(name) || DETERMINISTIC_STDLIB_GLOBAL_NAMES.has(name)) continue;
        diagnostics.push(
          qualificationDiagnostic("missing-binding", view.path, name, {
            binding: name,
            profile: "strict",
          }),
        );
      }
  } else if (moduleProfile === "relaxed") {
    if (!exempt) {
      relaxedSyntaxOf(view, header.sourceOwner === "program", diagnostics);
      awaitPositionsOf(view, diagnostics);
      jsxConfidenceOf(view, diagnostics);
      relaxedAmbientReferencesOf(view, header.relaxed.id, diagnostics);
    }
    componentTagBindingsOf(view, diagnostics);
  }
}

/**
 * What the issuer's composition derives from one module alone: its host facts against the record's
 * host tables (the steps the host entries run, `qualifyHostModule`). A function of the module's
 * view pieces, its profile, the tables and the registry.
 */
interface ModuleComposition {
  /** Absent for a module without a profile: its unit facts refuse it (`profile-descriptor-mismatch`). */
  readonly host: HostModuleFacts | undefined;
  readonly hostRefusals: readonly NfDiagnostic[];
}

function moduleComposition(
  pieces: NfViewUnitPieces,
  profile: InterpreterProfile | undefined,
  tables: HostAuthorityTables,
  registry: SharedHostRegistrySlot,
): ModuleComposition {
  const { path, body } = pieces.module;
  const checked: HostCheckedBinding[] = [];
  for (const binding of pieces.bindings) {
    if (binding.kind === "environment") {
      checked.push({ kind: "environment", local: binding.from.localName, slot: binding.slot });
    } else if (binding.kind === "internal-cell") {
      checked.push({ kind: "internal-cell", local: binding.from.localName, to: binding.to });
    }
  }
  const hostRefusals: NfDiagnostic[] = [];
  const host =
    profile === undefined
      ? undefined
      : qualifyHostModule(
          {
            path,
            profile,
            bindings: checked,
            // The module's own environment row of the slot: assembly checked that each binding has one.
            requirement: (slot) => pieces.environment.find((row) => row.localSlot === slot),
            body,
          },
          tables,
          registry,
          hostRefusals,
        );
  return Object.freeze({
    host,
    hostRefusals: hostRefusals.length === 0 ? NO_DIAGNOSTICS : Object.freeze(hostRefusals),
  });
}

/** The issuer's execution profile, its host registry, and the record and module profiles it encodes. */
interface IssuerExecutionProfileV1 extends ExecutionProfileV1 {
  readonly registry: SharedHostRegistrySlot;
  readonly record: NfRecordV1;
  readonly modules: readonly InterpreterProfile[];
}

function issuerExecutionProfileV1(
  record: NfRecordV1,
  modules: readonly InterpreterProfile[],
  previous: IssuerExecutionProfileV1 | undefined,
): IssuerExecutionProfileV1 | undefined {
  const execution = executionProfileV1(record, modules, previous);
  if (execution === undefined) return undefined;
  return Object.freeze({
    ...execution,
    registry: sharedHostRegistrySlot(sharedAdmissionHostRegistry(record))!,
    record,
    modules,
  });
}

function sameArrayRows<T>(
  left: readonly T[],
  right: readonly T[],
  same: (left: T, right: T) => boolean,
): boolean {
  return (
    left === right ||
    (left.length === right.length && left.every((row, index) => same(row, right[index]!)))
  );
}

/**
 * Whether `record` with `modules` has `retained`'s execution profile input, compared field by field
 * over what `executionProfileInput` writes. Only a deeply frozen retained record still holds it.
 */
function sameExecutionProfileInputV1(
  retained: IssuerExecutionProfileV1,
  record: NfRecordV1,
  modules: readonly InterpreterProfile[],
): boolean {
  const before = retained.record;
  return (
    deeplyFrozen(before) &&
    recordProfileKey(before.profile) === recordProfileKey(record.profile) &&
    sameArrayRows(before.units, record.units, (left, right) => left.path === right.path) &&
    sameArrayRows(retained.modules, modules, (left, right) => left === right) &&
    sameArrayRows(before.hostBindings, record.hostBindings, sameHostBindingV1) &&
    sameArrayRows(before.callGrants, record.callGrants, canonicalJsonEqual)
  );
}

// ── Issuer qualification ───────────
//
// The issuer runs every host-independent check once, before acceptance, split by what each reads:
//
// - `qualifyNfUnitAtIssuer`: one unit's module-local checks (`sharedModuleChecks`), which
//   read only the unit and the record's profile header. A process-wide map keeps them by unit
//   id, header and coverage verdict.
// - `composeNfIssuerQualification`: the checks that span modules (profile, entries,
//   projection ownership, cycles, external-target posture, record host tables, module
//   initialization) over the admitted view. Module initialization is incremental against a
//   retained state (`evaluateInitializers`).
//
// The composed execution has the id a host composes (`qualifyNfRecordForHost`) and no
// host registry, so it backs claims but never instantiates.

/** One prepared or decoded unit and the id its issuer minted. */
export interface NfIssuerUnit {
  readonly id: NfUnitId;
  readonly unit: NfUnitV1;
  readonly node: NormNode;
  /** A prepared unit's source module id (`PreparedNfUnit.sourceModuleId`); absent: `unit.moduleId`. */
  readonly sourceModuleId?: string;
}

/**
 * Coverage evidence for one covered template fill's output. It exempts only that exact
 * relaxed module NF of a program from the relaxed syntax, `await`, JSX-confidence and
 * ambient-reference checks. Strict modules, other module NF, application records (coverage is
 * program-only) and a fill with any free expression get no exemption; cross-module, profile,
 * ownership, initialization and host checks always run.
 */
export interface NfTemplateFillCoverageV1 {
  readonly kind: "covered-template-fill";
  /** The covered fill's output module NF id (the unit's source module id). */
  readonly moduleId: string;
  /** Node ids of fills outside the fixed grammar (free expressions); any one voids coverage. */
  readonly freeExpressions: readonly string[];
}

declare const issuerUnitFactsBrand: unique symbol;
/** One unit's issuer checks; opaque outside this package. */
export interface NfIssuerUnitFacts {
  readonly path: string;
  readonly unitId: NfUnitId;
  /** `"covered-template-fill"` when a covered template fill's coverage exempted the relaxed syntax checks. */
  readonly checks: "complete" | "covered-template-fill";
  readonly [issuerUnitFactsBrand]: true;
}
interface IssuerUnitSlot {
  readonly path: string;
  readonly unitId: NfUnitId;
  readonly profileKey: string;
  readonly exempt: boolean;
  readonly profile: InterpreterProfile;
  readonly diagnostics: readonly NfDiagnostic[];
}
const issuerUnits = new WeakMap<NfIssuerUnitFacts, IssuerUnitSlot>();
/**
 * Issuer unit facts by unit id, profile header and exemption, process-wide: the checks read
 * nothing else. At most 4,096 entries, least recently used out.
 */
const issuerFacts = new Map<string, NfIssuerUnitFacts>();
const ISSUER_FACTS_ENTRIES = 4_096;

declare const issuerStateBrand: unique symbol;
/** Retained issuer qualification of one record; a successor's composition reuses it. Opaque. */
export interface NfIssuerQualificationState {
  readonly recordId: NfRecordId;
  readonly [issuerStateBrand]: true;
}
interface IssuerStateSlot {
  readonly projection: "client" | "server";
  readonly partitionId: string;
  readonly linkingAbi: string;
  /** The record composed: a successor `updateNfRecord` derived from it is qualified by change. */
  readonly record: NfRecordV1;
  /** `recordProfileKey(record.profile)`: every unit's facts were qualified under it. */
  readonly profileKey: string;
  /** Whether any unit's facts carry a covered-template-fill exemption. */
  readonly exempt: boolean;
  /** Unit facts by path: a successor's initialization re-runs the units whose id changed. */
  readonly units: ReadonlyMap<string, NfIssuerUnitFacts>;
  /** The refusals of the units that have any, by path. */
  readonly refused: ReadonlyMap<string, readonly NfDiagnostic[]>;
  readonly initializer: InitializerEvaluationState;
  readonly execution: IssuerExecutionProfileV1;
  readonly composition: CompositionState;
}
const issuerStates = new WeakMap<NfIssuerQualificationState, IssuerStateSlot>();

const recordProfileKeys = new WeakMap<NfRecordProfileV1, string>();
const PROFILE_KEY_ENCODER = new TextEncoder();
/**
 * The digest of `profile`'s canonical JSON, compared for equality and part of each issuer facts
 * key: the text runs to over a kilobyte, and up to 4,096 keys are held.
 */
function recordProfileKey(profile: NfRecordProfileV1): string {
  let key = recordProfileKeys.get(profile);
  if (key === undefined) {
    key = hashCanonicalId("b3:", PROFILE_KEY_ENCODER.encode(canonicalJsonText(profile)));
    recordProfileKeys.set(profile, key);
  }
  return key;
}

export interface NfUnitIssuerQualificationRequest {
  readonly unit: NfIssuerUnit;
  /** The record's profile header (`record.profile`). */
  readonly profile: NfRecordProfileV1;
  readonly coverage?: NfTemplateFillCoverageV1;
}
export type NfUnitIssuerQualificationResult =
  | { readonly ok: true; readonly facts: NfIssuerUnitFacts; readonly reused: boolean }
  | {
      readonly ok: false;
      readonly diagnostics: readonly NfDiagnostic[];
      /** Absent only for a malformed unit; composition reports the refusals the facts carry. */
      readonly facts?: NfIssuerUnitFacts;
      readonly reused: boolean;
    };

function coveredTemplateFillExempt(request: NfUnitIssuerQualificationRequest): boolean {
  const coverage = request.coverage;
  return (
    coverage !== undefined &&
    coverage.kind === "covered-template-fill" &&
    request.profile.sourceOwner === "program" &&
    request.unit.unit.profile === "relaxed" &&
    coverage.moduleId === (request.unit.sourceModuleId ?? request.unit.unit.moduleId) &&
    coverage.freeExpressions.length === 0
  );
}

/**
 * One unit's module-local, host-independent issuer checks: profile selection and directives,
 * its ownership rows, and its module profile's refusals (strict: client placement, JSX, inline
 * server forms, kinds and input mutation, promise continuations, free names; relaxed: syntax,
 * `await` positions, JSX confidence, ambient references and component tags). Strict and profile
 * refusals come from here, so they precede acceptance on every prepared unit.
 */
export function qualifyNfUnitAtIssuer(
  request: NfUnitIssuerQualificationRequest,
): NfUnitIssuerQualificationResult {
  const { unit, id } = request.unit;
  const profileKey = recordProfileKey(request.profile);
  const exempt = coveredTemplateFillExempt(request);
  // The checks read the unit (its id names its bytes and path), the header and the exemption alone.
  const key = `${id}\0${exempt ? 1 : 0}\0${profileKey}`;
  const known = issuerFacts.get(key);
  if (known !== undefined) {
    issuerFacts.delete(key);
    issuerFacts.set(key, known);
    workCount("nf.issuer-unit.reused", 1);
    const { diagnostics } = issuerUnits.get(known)!;
    return diagnostics.length === 0
      ? { ok: true, facts: known, reused: true }
      : { ok: false, diagnostics, facts: known, reused: true };
  }
  workCount("nf.issuer-unit.checked", 1);
  const canonical = unitCheckDiagnostics(request, exempt);
  if (canonical === undefined) {
    return { ok: false, diagnostics: Object.freeze([forgedHandleDiagnostic()]), reused: false };
  }
  const facts = Object.freeze({
    path: unit.path,
    unitId: id,
    checks: exempt ? "covered-template-fill" : "complete",
  }) as NfIssuerUnitFacts;
  issuerUnits.set(
    facts,
    Object.freeze({
      path: unit.path,
      unitId: id,
      profileKey,
      exempt,
      profile: unit.profile,
      diagnostics: canonical,
    }),
  );
  issuerFacts.set(key, facts);
  if (issuerFacts.size > ISSUER_FACTS_ENTRIES) issuerFacts.delete(issuerFacts.keys().next().value!);
  return canonical.length === 0
    ? { ok: true, facts, reused: false }
    : { ok: false, diagnostics: canonical, facts, reused: false };
}

/** One unit's checks, canonical and uncached; undefined for a unit that is no module of the projection. */
function unitCheckDiagnostics(
  request: NfUnitIssuerQualificationRequest,
  exempt: boolean,
): readonly NfDiagnostic[] | undefined {
  const { unit, node } = request.unit;
  const view = unitModuleView(unit, node);
  if (view === undefined || unit.projection !== request.profile.projection) return undefined;
  const diagnostics: NfDiagnostic[] = [];
  workTimed("nf.issuer-unit", () =>
    sharedModuleChecks(view, request.profile, unit.profile, exempt, diagnostics),
  );
  return diagnostics.length === 0 ? Object.freeze([]) : canonicalDiagnostics(diagnostics);
}

export interface NfIssuerCompositionRequest {
  /** The view admitted from `record` and the units the facts were qualified from. */
  readonly admitted: AdmittedNfRecord;
  readonly record: NfRecordV1;
  /** One entry per record unit, in any order, from `qualifyNfUnitAtIssuer` with `record.profile`. */
  readonly units: readonly NfIssuerUnitFacts[];
  /** Every interpreted source module of the projection pair: projection ownership derives over them. */
  readonly sourceModulePaths: readonly string[];
  /** The state of a predecessor record of the same partition: module initialization re-runs incrementally. */
  readonly previous?: NfIssuerQualificationState;
  /**
   * The projections the caller derived over `sourceModulePaths` with its declaration-graph walk
   * (`deriveNfProjections`, `nfProjectionsOf`). Projection ownership is
   * checked against them; the view's modules are not derived again.
   */
  readonly projections: NfProjections;
}

/** What one composition evaluated; whole-program work is named, never hidden. */
export interface NfIssuerCompositionWork {
  readonly initializer: {
    /** `cold`: no usable predecessor; `whole-program`: a predecessor, but every step re-ran (`reason`). */
    readonly mode: "cold" | "incremental" | "whole-program";
    readonly reason?: InitializerWholeProgramReason | "incompatible-previous";
    /** Module paths whose initialization step ran, in evaluation order. */
    readonly evaluated: readonly string[];
  };
}

export type NfIssuerCompositionResult =
  | {
      readonly ok: true;
      readonly execution: QualifiedSharedNfExecution;
      readonly state: NfIssuerQualificationState;
      readonly work: NfIssuerCompositionWork;
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly NfDiagnostic[];
      /** Absent for a forged or inconsistent request; otherwise a successor can compose warm from it. */
      readonly state?: NfIssuerQualificationState;
      readonly work?: NfIssuerCompositionWork;
    };

interface IssuerExecutionSlot {
  readonly view: NfRecordView;
  readonly profile: SharedNfExecutionProfile;
  readonly targets: readonly NfExternalTargetDescriptor[];
}
/** Issuer executions: claim owners only. `sharedNfExecutionSlotOf` has no slot for them. */
const issuerExecutions = new WeakMap<QualifiedSharedNfExecution, IssuerExecutionSlot>();

/**
 * Compose the issuer's qualification of `record` from its units' issuer facts plus the checks
 * that span modules, and mint its execution: `executionId` is the one a host composes for the same
 * record (`qualifyNfRecordForHost`), and there is no host registry.
 */
export function composeNfIssuerQualification(
  request: NfIssuerCompositionRequest,
): NfIssuerCompositionResult {
  workCount("nf.issuer-compose.units", request.units.length);
  return workTimed("nf.issuer-compose", () => composeNfIssuerQualificationUntimed(request));
}

const forgedComposition = (): NfIssuerCompositionResult => ({
  ok: false,
  diagnostics: Object.freeze([forgedHandleDiagnostic()]),
});

/** Snapshots of frozen source path arrays: a frozen array of data properties cannot change. */
const sourcePathSnapshots = new WeakMap<readonly string[], readonly string[]>();

/**
 * The source module paths, snapshotted; undefined when they are not distinct strings. A frozen
 * array's snapshot is taken once, so a caller that keeps the array keeps the snapshot.
 */
function sourcePathsOf(value: readonly string[]): readonly string[] | undefined {
  const known = sourcePathSnapshots.get(value);
  if (known !== undefined) return known;
  const paths = ownDataArraySnapshot(value);
  if (
    paths === undefined ||
    !paths.every((path) => typeof path === "string") ||
    new Set(paths).size !== paths.length
  )
    return undefined;
  if (Object.isFrozen(value)) sourcePathSnapshots.set(value, paths as readonly string[]);
  return paths as readonly string[];
}

/** Whether `view` is `record`'s admitted view by its header and size. */
const viewHeaderHolds = (view: NfRecordView, record: NfRecordV1): boolean =>
  view.modules.length === record.units.length &&
  view.abi === record.linkingAbi &&
  view.partition.partitionId === record.partitionId &&
  view.partition.projection === record.projection;

function composeNfIssuerQualificationUntimed(
  request: NfIssuerCompositionRequest,
): NfIssuerCompositionResult {
  const { record } = request;
  const view = admittedRecords.get(request.admitted);
  const sourcePaths = sourcePathsOf(request.sourceModulePaths);
  if (
    view === undefined ||
    sourcePaths === undefined ||
    request.units.length !== record.units.length ||
    !viewHeaderHolds(view, record)
  )
    return forgedComposition();
  const profileKey = recordProfileKey(record.profile);
  const units = new Map<string, NfIssuerUnitFacts>();
  const refused = new Map<string, readonly NfDiagnostic[]>();
  let exempt = false;
  for (const facts of request.units) {
    const slot = issuerUnits.get(facts);
    if (slot === undefined || slot.profileKey !== profileKey || units.has(slot.path))
      return forgedComposition();
    units.set(slot.path, facts);
    if (slot.diagnostics.length > 0) refused.set(slot.path, slot.diagnostics);
    exempt ||= slot.exempt;
  }
  // The view was assembled from exactly these units, in roster order.
  for (const [index, { path, unitId }] of record.units.entries()) {
    if (view.modules[index]!.path !== path || units.get(path)?.unitId !== unitId)
      return forgedComposition();
  }
  if (
    new Set(record.initialization).size !== record.units.length ||
    record.initialization.some((path) => !units.has(path))
  )
    return forgedComposition();
  return composeIssuer({
    admitted: request.admitted,
    record,
    view,
    sourcePaths,
    projections: request.projections,
    profileKey,
    units,
    refused,
    exempt,
    previous: request.previous === undefined ? undefined : issuerStates.get(request.previous),
  });
}

/**
 * What a composition derived module by module, and the record-level results over those, each with
 * the inputs it read: a successor composed by change (`IssuerComposition.changed`) derives only the
 * changed modules again and keeps the rest while the inputs they read hold.
 */
interface CompositionState {
  readonly pieces: ReadonlyMap<string, NfViewUnitPieces>;
  /** The execution whose host tables and registry `modules`' host facts read. */
  readonly execution: IssuerExecutionProfileV1;
  readonly modules: ReadonlyMap<string, ModuleComposition>;
  /** `ModuleComposition.hostRefusals` of the modules that have any. */
  readonly hostRefused: ReadonlyMap<string, readonly NfDiagnostic[]>;
  /** The host facts of the modules with strict edges. */
  readonly strict: ReadonlyMap<string, HostModuleFacts>;
  /** The host facts of the modules that use host bindings. */
  readonly bindingUsers: ReadonlyMap<string, HostModuleFacts>;
  /** `hostAuthorityRefusals` over `modules` and the record's rows. */
  readonly hostAuthority: readonly NfDiagnostic[];
  readonly projectionRows: ReadonlyMap<string, NfModuleProjectionRows>;
  /** `moduleOwnershipRefusals` of the modules (view's or projections') that have any. */
  readonly ownershipRefused: ReadonlyMap<string, readonly NfDiagnostic[]>;
  readonly sourcePaths: readonly string[];
  readonly source: SourceOwnership;
}

/** Host tables by frozen host-binding table, then by frozen grant table: a pure function of both. */
const hostTablesByRows = new WeakMap<
  readonly SharedHostBinding[],
  { readonly callGrants: readonly SharedCallGrant[]; readonly tables: HostAuthorityTables }
>();

function issuerHostTables(record: NfRecordV1): HostAuthorityTables {
  const known = hostTablesByRows.get(record.hostBindings);
  if (known?.callGrants === record.callGrants) return known.tables;
  const tables = hostAuthorityTables(record);
  if (deeplyFrozen(record.hostBindings) && deeplyFrozen(record.callGrants))
    hostTablesByRows.set(record.hostBindings, { callGrants: record.callGrants, tables });
  return tables;
}

/**
 * The checks that read modules: each module's host facts, projection ownership per module and over
 * the source set, host authority over the record's rows, and the partition cycle check.
 * Their refusals go to `diagnostics`.
 *
 * With `before` (a composition of the predecessor record this one was derived from), only the
 * changed modules are derived again, with another execution also the modules that use host
 * bindings or have strict edges (the only ones whose host facts read its tables and registry), and
 * a module whose projection rows object changed is checked again for ownership. Each record-level
 * result is kept while the inputs it reads hold: host authority while the execution is the same
 * and no derived module uses other host bindings or has or is the target of a strict edge; source
 * ownership while the source path array and the module set are.
 */
function composeModules(
  input: IssuerComposition,
  pieces: ReadonlyMap<string, NfViewUnitPieces>,
  execution: IssuerExecutionProfileV1,
  profileOf: (path: string) => InterpreterProfile | undefined,
  before: CompositionState | undefined,
  diagnostics: NfDiagnostic[],
): CompositionState {
  const { record } = input;
  const projection = input.view.partition.projection;
  const changed = input.changed ?? [];
  const derive = (path: string): ModuleComposition | undefined => {
    const piece = pieces.get(path);
    return piece === undefined
      ? undefined
      : moduleComposition(piece, profileOf(path), issuerHostTables(record), execution.registry);
  };

  // Each module's composition.
  let modules: ReadonlyMap<string, ModuleComposition>;
  let hostRefused: ReadonlyMap<string, readonly NfDiagnostic[]>;
  let strict: ReadonlyMap<string, HostModuleFacts>;
  let bindingUsers: ReadonlyMap<string, HostModuleFacts>;
  let hostAuthority: readonly NfDiagnostic[] | undefined;
  if (before !== undefined) {
    const sameExecution = before.execution === execution;
    const derived = new Set(changed);
    if (!sameExecution) {
      for (const path of before.strict.keys()) derived.add(path);
      for (const path of before.bindingUsers.keys()) derived.add(path);
    }
    const moduleChanges: (readonly [string, ModuleComposition | undefined])[] = [];
    let hostRowsRead = !sameExecution;
    for (const path of derived) {
      const old = before.modules.get(path);
      const next = derive(path);
      moduleChanges.push([path, next]);
      if (
        !sameStrings(old?.host?.usedBindings ?? [], next?.host?.usedBindings ?? []) ||
        (old?.host?.strictEdges.length ?? 0) > 0 ||
        (next?.host?.strictEdges.length ?? 0) > 0
      )
        hostRowsRead = true;
    }
    const factsWhere = (keep: (facts: HostModuleFacts) => boolean) =>
      moduleChanges.map(
        ([path, next]) =>
          [path, next?.host !== undefined && keep(next.host) ? next.host : undefined] as const,
      );
    modules = withChanges(before.modules, moduleChanges);
    hostRefused = withChanges(
      before.hostRefused,
      moduleChanges.map(([path, next]) => [
        path,
        next === undefined || next.hostRefusals.length === 0 ? undefined : next.hostRefusals,
      ]),
    );
    strict = withChanges(
      before.strict,
      factsWhere((facts) => facts.strictEdges.length > 0),
    );
    bindingUsers = withChanges(
      before.bindingUsers,
      factsWhere((facts) => facts.usedBindings.length > 0),
    );
    // A strict edge reads its target module's profile and body.
    if (
      !hostRowsRead &&
      ![...before.strict.values()].some((facts) =>
        facts.strictEdges.some((edge) => derived.has(edge.to.modulePath)),
      )
    )
      hostAuthority = before.hostAuthority;
  } else {
    const all = new Map<string, ModuleComposition>();
    const refused = new Map<string, readonly NfDiagnostic[]>();
    const strictModules = new Map<string, HostModuleFacts>();
    const users = new Map<string, HostModuleFacts>();
    for (const path of pieces.keys()) {
      const module = derive(path)!;
      all.set(path, module);
      if (module.hostRefusals.length > 0) refused.set(path, module.hostRefusals);
      if (module.host !== undefined && module.host.strictEdges.length > 0)
        strictModules.set(path, module.host);
      if (module.host !== undefined && module.host.usedBindings.length > 0)
        users.set(path, module.host);
    }
    modules = all;
    hostRefused = refused;
    strict = strictModules;
    bindingUsers = users;
  }
  if (hostAuthority === undefined) {
    const used = new Set<string>();
    for (const facts of bindingUsers.values()) for (const key of facts.usedBindings) used.add(key);
    const refusals: NfDiagnostic[] = [];
    hostAuthorityRefusals(
      strict.values(),
      (path) => modules.get(path)?.host,
      used,
      record,
      refusals,
    );
    hostAuthority = Object.freeze(refusals);
  }

  // Projection ownership: over the source set, then per module.
  const projectionRows = nfProjectionModules(input.projections);
  const moduleSetKept =
    before !== undefined && changed.every((path) => before.pieces.has(path) === pieces.has(path));
  const source =
    before !== undefined && moduleSetKept && before.sourcePaths === input.sourcePaths
      ? before.source
      : sourceOwnership(pieces, input.sourcePaths);
  const ownershipOf = (path: string): readonly [string, readonly NfDiagnostic[] | undefined] => {
    const refusals = moduleOwnershipRefusals(
      pieces.get(path)?.owned ?? [],
      projectionRows.get(path),
      projection,
    );
    return [path, refusals.length === 0 ? undefined : refusals];
  };
  let ownershipRefused: ReadonlyMap<string, readonly NfDiagnostic[]>;
  if (before === undefined) {
    const paths = new Set([...pieces.keys(), ...projectionRows.keys()]);
    ownershipRefused = withChanges(new Map(), [...paths].map(ownershipOf));
  } else {
    const touched = new Set(changed);
    if (projectionRows !== before.projectionRows) {
      for (const [path, rows] of projectionRows)
        if (before.projectionRows.get(path) !== rows) touched.add(path);
      for (const path of before.projectionRows.keys())
        if (!projectionRows.has(path)) touched.add(path);
    }
    workCount("nf.issuer-compose.ownership-modules", touched.size);
    ownershipRefused = withChanges(before.ownershipRefused, [...touched].map(ownershipOf));
  }
  diagnostics.push(...source.refusals);
  if (!source.gap) for (const refusals of ownershipRefused.values()) diagnostics.push(...refusals);

  for (const refusals of hostRefused.values()) diagnostics.push(...refusals);
  diagnostics.push(...hostAuthority);

  if (partitionCycle(record.partitionDependencyEdges))
    diagnostics.push(qualificationDiagnostic("dependency-cycle"));

  return Object.freeze({
    pieces,
    execution,
    modules,
    hostRefused,
    strict,
    bindingUsers,
    hostAuthority,
    projectionRows,
    ownershipRefused,
    sourcePaths: input.sourcePaths,
    source,
  });
}

/** One issuer composition over checked unit facts. */
interface IssuerComposition {
  readonly admitted: AdmittedNfRecord;
  readonly record: NfRecordV1;
  readonly view: NfRecordView;
  readonly sourcePaths: readonly string[];
  readonly projections: NfProjections;
  readonly profileKey: string;
  /** Every unit's facts by path, each qualified under `profileKey` from the record's unit. */
  readonly units: ReadonlyMap<string, NfIssuerUnitFacts>;
  readonly refused: ReadonlyMap<string, readonly NfDiagnostic[]>;
  readonly exempt: boolean;
  readonly previous: IssuerStateSlot | undefined;
  /**
   * By change: `previous` holds the record this one was derived from, and every path outside
   * `changed` keeps its unit. Absent: the changed units are found by comparing every unit.
   */
  readonly changed?: readonly string[];
}

function composeIssuer(input: IssuerComposition): NfIssuerCompositionResult {
  const { record, view, units, previous } = input;
  const profileOf = (path: string): InterpreterProfile | undefined => {
    const facts = units.get(path);
    return facts === undefined ? undefined : issuerUnits.get(facts)!.profile;
  };
  const diagnostics: NfDiagnostic[] = [];
  for (const refusals of input.refused.values()) diagnostics.push(...refusals);
  const compatible =
    previous !== undefined &&
    previous.projection === record.projection &&
    previous.partitionId === record.partitionId &&
    previous.linkingAbi === record.linkingAbi;
  const retained = compatible ? previous.execution : undefined;
  // By change with no unit added, removed or given another profile, the module profiles are the
  // retained execution's (it holds the predecessor record's); otherwise they are read per unit.
  const modules =
    input.changed !== undefined &&
    retained !== undefined &&
    input.changed.every((path) => {
      const before = previous!.units.get(path);
      return (
        before !== undefined &&
        units.has(path) &&
        issuerUnits.get(before)!.profile === profileOf(path)
      );
    })
      ? retained.modules
      : Object.freeze(record.units.map(({ path }) => profileOf(path)!));
  let execution: IssuerExecutionProfileV1;
  if (retained !== undefined && sameExecutionProfileInputV1(retained, record, modules)) {
    execution = retained;
    workCount("nf.issuer-execution-profile.reused", 1);
    if (
      reuseAssertEnabled() &&
      !sameBytes(
        retained.encoding.bytes,
        encodeSharedNfExecutionProfile(executionProfileInput(record, modules)),
      )
    )
      throw new Error(
        "issuer qualification: the retained execution profile's input differs from the record's (KARST_REUSE_ASSERT)",
      );
  } else {
    const encoded = issuerExecutionProfileV1(record, modules, retained);
    if (encoded === undefined)
      return { ok: false, diagnostics: Object.freeze([profileDescriptorDiagnostic()]) };
    execution = encoded;
  }
  const profile = execution.profile;
  validateRelaxedProfile(profile.relaxed, diagnostics);
  validateProfile(profile.strict, diagnostics);
  if (
    profile.projection !== view.partition.projection ||
    profile.relaxed.projection !== profile.projection
  ) {
    diagnostics.push(qualificationDiagnostic("unsupported-projection"));
  }
  const pieces = nfViewPiecesOf(view)!;
  const composition = composeModules(
    input,
    pieces,
    execution,
    profileOf,
    compatible && input.changed !== undefined ? previous.composition : undefined,
    diagnostics,
  );
  validateEntryTargets(view, pieces, diagnostics);
  if (!composition.source.gap)
    validateCrossHostLinks(view, view.partition.projection, input.projections, diagnostics);
  validateDynamicImportTargets(view, input.projections, profileOf, diagnostics);
  // The view's own targets: each binding's ABI posture (the execution-id material), and each entry's.
  const targets = viewExecutionTargets(view, diagnostics);
  validateEntryAbis(view, diagnostics);

  let initializer: InitializerEvaluation;
  const positions = initializerPositionsOf(record.initialization);
  if (compatible) {
    const changed = new Set<string>();
    const unitChanged = (path: string) =>
      previous.units.get(path)?.unitId !== units.get(path)?.unitId;
    if (input.changed !== undefined) {
      for (const path of input.changed) if (unitChanged(path)) changed.add(path);
    } else {
      for (const path of previous.units.keys()) if (unitChanged(path)) changed.add(path);
      for (const path of units.keys()) if (!previous.units.has(path)) changed.add(path);
    }
    initializer = evaluateInitializers(view, sharedInitializerFlags(view), positions, {
      previous: previous.initializer,
      changed,
      byChange: input.changed !== undefined,
    });
  } else {
    initializer = evaluateInitializers(view, sharedInitializerFlags(view), positions);
  }
  diagnostics.push(...initializer.diagnostics);
  workCount("nf.issuer-compose.initializer-evaluations", initializer.evaluated.length);
  const work: NfIssuerCompositionWork = Object.freeze({
    initializer: Object.freeze({
      mode: previous !== undefined && !compatible ? ("whole-program" as const) : initializer.mode,
      ...(previous !== undefined && !compatible
        ? { reason: "incompatible-previous" as const }
        : initializer.reason === undefined
          ? {}
          : { reason: initializer.reason }),
      evaluated: Object.freeze(initializer.evaluated),
    }),
  });
  const state = Object.freeze({ recordId: input.admitted.id }) as NfIssuerQualificationState;
  issuerStates.set(
    state,
    Object.freeze({
      projection: record.projection,
      partitionId: record.partitionId,
      linkingAbi: record.linkingAbi,
      record,
      profileKey: input.profileKey,
      exempt: input.exempt,
      units,
      refused: input.refused,
      initializer: initializer.state,
      execution,
      composition,
    }),
  );
  if (diagnostics.length > 0)
    return { ok: false, diagnostics: canonicalDiagnostics(diagnostics), state, work };

  // The issuer's id is the one hosts compose over the same record.
  const executionId = sharedExecutionId(input.admitted.id, execution.digest, targets);
  const qualified = Object.freeze({
    recordId: input.admitted.id,
    executionId,
    profileId: profile.id,
    projection: profile.projection,
  }) as QualifiedSharedNfExecution;
  issuerExecutions.set(qualified, Object.freeze({ view, profile, targets }));
  return { ok: true, execution: qualified, state, work };
}

export interface NfIssuerRecordQualificationRequest {
  /** One preparation's admitted view, record and units (a `PreparedNfRecord`). */
  readonly prepared: {
    readonly admitted: AdmittedNfRecord;
    readonly record: NfRecordV1;
    readonly units: ReadonlyMap<string, NfIssuerUnit>;
  };
  readonly sourceModulePaths: readonly string[];
  /** Programs only: coverage evidence for a module path's covered fill output. */
  readonly coverage?: (modulePath: string) => NfTemplateFillCoverageV1 | undefined;
  /** As `NfIssuerCompositionRequest.previous`. */
  readonly previous?: NfIssuerQualificationState;
  /** As `NfIssuerCompositionRequest.projections`. */
  readonly projections: NfProjections;
}

export type NfIssuerRecordQualificationResult = NfIssuerCompositionResult & {
  /**
   * Units whose module-local checks ran, and units whose facts were reused, among the units
   * visited: every unit, or by change only the changed ones (the others' facts are carried).
   */
  readonly units: { readonly checked: readonly string[]; readonly reused: readonly string[] };
};

/**
 * The issuer's qualification of one preparation: the units' module-local checks, then the
 * composition. It replaces the producers' whole-program placeholder qualification.
 *
 * By change: when `previous` is the state of the record `updateNfRecord` derived this one from
 * (`nfRecordChangesSince`, keyed on both exact record objects), under the same profile header, and
 * no unit of that state is exempt and this request's coverage exempts no unchanged unit, only the
 * changed units are visited (under the request's coverage); every other unit keeps its unit id, so
 * its facts (a function of unit id, header and exemption alone) are the predecessor state's.
 * Otherwise every unit is visited, and a declined `previous` counts
 * `nf.issuer-qualification.by-change-declined`. Under `KARST_REUSE_ASSERT=assert` the carried
 * facts must equal a visit of every unit, and the composition by change the whole composition,
 * else this throws.
 */
export function qualifyNfRecordAtIssuer(
  request: NfIssuerRecordQualificationRequest,
): NfIssuerRecordQualificationResult {
  return workTimed("nf.issuer-qualification", () => qualifyNfRecordAtIssuerUntimed(request));
}

function qualifyNfRecordAtIssuerUntimed(
  request: NfIssuerRecordQualificationRequest,
): NfIssuerRecordQualificationResult {
  const byChange = byChangeBasis(request);
  if (byChange !== undefined) return qualifyByChange(request, byChange.slot, byChange.changed);
  const { prepared } = request;
  const checked: string[] = [];
  const reused: string[] = [];
  const facts: NfIssuerUnitFacts[] = [];
  const malformed: NfDiagnostic[] = [];
  for (const { path } of prepared.record.units) {
    const result = qualifyRecordUnit(request, path);
    if (result === undefined) {
      malformed.push(forgedHandleDiagnostic());
      continue;
    }
    (result.reused ? reused : checked).push(path);
    if (result.facts === undefined) malformed.push(...(result.ok ? [] : result.diagnostics));
    else facts.push(result.facts);
  }
  const units = Object.freeze({ checked: Object.freeze(checked), reused: Object.freeze(reused) });
  if (malformed.length > 0)
    return { ok: false, diagnostics: canonicalDiagnostics(malformed), units };
  return {
    ...composeNfIssuerQualification({
      admitted: prepared.admitted,
      record: prepared.record,
      units: facts,
      sourceModulePaths: request.sourceModulePaths,
      ...(request.previous === undefined ? {} : { previous: request.previous }),
      projections: request.projections,
    }),
    units,
  };
}

/** One record unit's issuer facts; undefined when the preparation has no unit at `path`. */
function qualifyRecordUnit(
  request: NfIssuerRecordQualificationRequest,
  path: string,
): NfUnitIssuerQualificationResult | undefined {
  const unit = request.prepared.units.get(path);
  if (unit === undefined) return undefined;
  const coverage = request.coverage?.(path);
  return qualifyNfUnitAtIssuer({
    unit,
    profile: request.prepared.record.profile,
    ...(coverage === undefined ? {} : { coverage }),
  });
}

/** The predecessor state and changed paths a by-change qualification takes, or undefined. */
function byChangeBasis(
  request: NfIssuerRecordQualificationRequest,
): { readonly slot: IssuerStateSlot; readonly changed: readonly string[] } | undefined {
  if (request.previous === undefined) return undefined;
  const { record } = request.prepared;
  const slot = issuerStates.get(request.previous);
  if (slot !== undefined && !slot.exempt && slot.profileKey === recordProfileKey(record.profile)) {
    const changed = nfRecordChangesSince(record, slot.record);
    if (changed !== undefined && !exemptOutside(request, changed)) return { slot, changed };
  }
  workCount("nf.issuer-qualification.by-change-declined", 1);
  return undefined;
}

/**
 * Whether the request's coverage exempts a unit outside `changed`: its carried facts, qualified
 * without the exemption, would not be the unit's facts. Asks the coverage of every unit.
 */
function exemptOutside(
  request: NfIssuerRecordQualificationRequest,
  changed: readonly string[],
): boolean {
  if (request.coverage === undefined) return false;
  const { prepared } = request;
  const changedPaths = new Set(changed);
  for (const { path } of prepared.record.units) {
    if (changedPaths.has(path)) continue;
    const coverage = request.coverage(path);
    const unit = prepared.units.get(path);
    if (
      coverage !== undefined &&
      unit !== undefined &&
      coveredTemplateFillExempt({ unit, profile: prepared.record.profile, coverage })
    )
      return true;
  }
  return false;
}

function qualifyByChange(
  request: NfIssuerRecordQualificationRequest,
  previous: IssuerStateSlot,
  changedPaths: readonly string[],
): NfIssuerRecordQualificationResult {
  const { prepared } = request;
  const { record } = prepared;
  const rows = admittedUnitIds.get(prepared.admitted);
  const checked: string[] = [];
  const reused: string[] = [];
  const unitChanges: (readonly [string, NfIssuerUnitFacts | undefined])[] = [];
  const refusedChanges: (readonly [string, readonly NfDiagnostic[] | undefined])[] = [];
  const malformed: NfDiagnostic[] = [];
  let exempt = false;
  for (const path of changedPaths) {
    const unitId = rows?.get(path);
    if (unitId === undefined) {
      // Removed from the roster.
      unitChanges.push([path, undefined]);
      refusedChanges.push([path, undefined]);
      continue;
    }
    const result = qualifyRecordUnit(request, path);
    if (result === undefined) {
      malformed.push(forgedHandleDiagnostic());
      continue;
    }
    (result.reused ? reused : checked).push(path);
    if (result.facts === undefined) {
      malformed.push(...(result.ok ? [] : result.diagnostics));
      continue;
    }
    if (result.facts.unitId !== unitId) {
      malformed.push(forgedHandleDiagnostic());
      continue;
    }
    unitChanges.push([path, result.facts]);
    refusedChanges.push([path, result.ok ? undefined : result.diagnostics]);
    exempt ||= issuerUnits.get(result.facts)!.exempt;
  }
  const units = Object.freeze({ checked: Object.freeze(checked), reused: Object.freeze(reused) });
  if (malformed.length > 0)
    return { ok: false, diagnostics: canonicalDiagnostics(malformed), units };
  workCount("nf.issuer-compose.units", checked.length + reused.length);
  workCount(
    "nf.issuer-compose.units-carried",
    record.units.length - checked.length - reused.length,
  );
  return {
    ...workTimed("nf.issuer-compose", (): NfIssuerCompositionResult => {
      const view = admittedRecords.get(prepared.admitted);
      const sourcePaths = sourcePathsOf(request.sourceModulePaths);
      const factsByPath = withChanges(previous.units, unitChanges);
      if (
        view === undefined ||
        sourcePaths === undefined ||
        factsByPath.size !== record.units.length ||
        !viewHeaderHolds(view, record) ||
        (record.initialization !== previous.record.initialization &&
          (new Set(record.initialization).size !== record.units.length ||
            record.initialization.some((path) => !factsByPath.has(path))))
      )
        return forgedComposition();
      const refused = withChanges(previous.refused, refusedChanges);
      if (reuseAssertEnabled())
        workUnobserved(() => assertCarriedFacts(request, factsByPath, refused));
      const composition: IssuerComposition = {
        admitted: prepared.admitted,
        record,
        view,
        sourcePaths,
        projections: request.projections,
        profileKey: previous.profileKey,
        units: factsByPath,
        refused,
        exempt,
        previous,
      };
      const composed = composeIssuer({ ...composition, changed: changedPaths });
      if (reuseAssertEnabled())
        workUnobserved(() =>
          assertComposedByChange(composed, composeIssuer({ ...composition, previous: undefined })),
        );
      return composed;
    }),
    units,
  };
}

/**
 * `KARST_REUSE_ASSERT`: a composition by change must have the verdict, refusals and execution id of
 * the whole composition of the same record and unit facts with no predecessor.
 */
function assertComposedByChange(
  byChange: NfIssuerCompositionResult,
  whole: NfIssuerCompositionResult,
): void {
  const outcome = (result: NfIssuerCompositionResult): string =>
    result.ok ? `ok ${result.execution.executionId}` : canonicalJsonText(result.diagnostics);
  if (outcome(byChange) !== outcome(whole))
    throw new Error(
      `issuer composition by change differs from the whole composition (KARST_REUSE_ASSERT): ${outcome(byChange)} against ${outcome(whole)}`,
    );
}

/**
 * `KARST_REUSE_ASSERT`: the facts and refusals a by-change qualification carried must equal every
 * record unit's checks run again, uncached (the process-wide facts map is neither read nor
 * reordered, so the run's checked and reused counts are production's).
 */
function assertCarriedFacts(
  request: NfIssuerRecordQualificationRequest,
  units: ReadonlyMap<string, NfIssuerUnitFacts>,
  refused: ReadonlyMap<string, readonly NfDiagnostic[]>,
): void {
  const fail = (path: string) => {
    throw new Error(
      `issuer qualification by change: the carried facts of ${path} differ from a full visit (KARST_REUSE_ASSERT)`,
    );
  };
  const { record } = request.prepared;
  const profileKey = recordProfileKey(record.profile);
  let refusing = 0;
  for (const { path, unitId } of record.units) {
    const unit = request.prepared.units.get(path);
    const carried = units.get(path);
    if (unit === undefined || carried === undefined) return fail(path);
    const coverage = request.coverage?.(path);
    const unitRequest: NfUnitIssuerQualificationRequest = {
      unit,
      profile: record.profile,
      ...(coverage === undefined ? {} : { coverage }),
    };
    const exempt = coveredTemplateFillExempt(unitRequest);
    const checked = unitCheckDiagnostics(unitRequest, exempt);
    const before = issuerUnits.get(carried)!;
    const diagnostics = refused.get(path) ?? [];
    if (diagnostics.length > 0) refusing += 1;
    if (
      checked === undefined ||
      unit.id !== unitId ||
      before.unitId !== unitId ||
      before.profileKey !== profileKey ||
      before.exempt !== exempt ||
      before.profile !== unit.unit.profile ||
      canonicalJsonText(before.diagnostics) !== canonicalJsonText(checked) ||
      canonicalJsonText(diagnostics) !== canonicalJsonText(checked)
    )
      return fail(path);
  }
  if (refusing !== refused.size) return fail("a removed unit");
}
