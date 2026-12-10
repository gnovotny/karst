import { canonicalBytewiseCompare } from "@karst/crypto";

import {
  declarationReferences,
  walkDeclarationReferenceGraph,
  type DeclarationReference,
} from "./declaration-dependencies";
import {
  canonicalDeclKey,
  declarationLocalNames,
  type DeclIndex,
  type DeclKey,
  type DeclNode,
} from "./decl-index";
import { ambientAuthorityPolicyForTop, type AmbientAuthorityPolicy } from "./executor-policy";
import { KIND_CLASS, KIND_SET, type NormKind } from "./kinds";
import {
  lexicalBindingOccurrencesForChild,
  type LexicalBindingKind,
  type LexicalBindingOccurrence,
} from "./lexical-scope";
import {
  planCaptures,
  resolveComponentPropReference,
  type CapturePlan,
  type CapturePlanRefusal,
  type PlanCapturesOptions,
} from "./plan-captures";
import {
  isDeclTarget,
  resolveBinding,
  type BindingResolution,
  type CaptureSite,
  type TemplateBindingSite,
} from "./resolve-binding";
import {
  Attr,
  Call,
  Element,
  Ident,
  InlineServerCallableDecl,
  InlineServerFunction,
  SpreadAttr,
  VarDecl,
} from "./generated/nodes.gen";
import { childAt, childCount, nodeAtPath } from "./schema/walk";
import { isUnshadowedPinnedOpenClientAmbientRefusal } from "./deterministic-stdlib";
import { isServerModuleExport, serverModuleExportCallable } from "./tier";

type ClosureRole = "callable" | "read";

/** Exact occurrence inside one canonical declaration-index owner. */
export interface CanonicalClosureOccurrence {
  readonly owner: DeclKey;
  readonly occurrencePath: readonly number[];
  readonly role: ClosureRole;
}

/** Injective revision-local key for an exact analyzed occurrence and role. */
export function canonicalClosureOccurrenceKey(occurrence: CanonicalClosureOccurrence): string {
  const role = occurrence.role === "callable" ? "C" : "R";
  return (
    `${canonicalDeclKey(occurrence.owner)}${role}${occurrence.occurrencePath.length}:` +
    occurrence.occurrencePath.map((index) => `${index};`).join("")
  );
}

/** Claimed disposition, authenticated against authority derived from the occurrence. */
export type ClosureExecutorPlacement = "retained-source" | "projected-runtime";

/** Exact non-module binding occurrence inside the canonical owner. */
interface ClosureLexicalTarget {
  readonly kind: "lexical";
  readonly owner: DeclKey;
  readonly occurrencePath: readonly number[];
  readonly atomIndex?: number;
  readonly localName: string;
  readonly bindingKind: LexicalBindingKind;
}

interface ClosureLexicalBindingResolution {
  readonly status: "bound";
  readonly layer: "lexical";
  readonly origin: "local";
  readonly target: ClosureLexicalTarget;
  readonly namespace: "legal";
}

/** Exact source binding for a resolved non-project module import. */
interface ClosureExternalImportTarget {
  readonly kind: "external-import";
  readonly modulePath: string;
  readonly localName: string;
}

interface ClosureExternalImportResolution {
  readonly status: "bound";
  readonly layer: "module-import";
  readonly origin: "import";
  readonly target: ClosureExternalImportTarget;
  readonly namespace: "legal";
}

type ClosureBindingResolution =
  | BindingResolution
  | ClosureLexicalBindingResolution
  | ClosureExternalImportResolution;

type ClosureDependencyScope =
  | "occurrence"
  | { readonly helper: Omit<CanonicalClosureOccurrence, "role"> };

export interface ResolvedClosureDependency {
  readonly scope: ClosureDependencyScope;
  readonly reference: DeclarationReference;
  readonly resolution: Exclude<ClosureBindingResolution, { readonly status: "absent" }>;
}

export interface ClosureLexicalEnvironment extends PlanCapturesOptions {
  readonly declIndex: DeclIndex;
  /** Ambient names admitted only after canonical placement selects the server module. */
  readonly isProjectedAmbientName?: (name: string) => boolean;
  readonly handlerSite?: string;
  readonly templateBindings?: readonly TemplateBindingSite[];
  /**
   * Exact source facts for an absent retained-client reference. The adapter
   * may authenticate a syntactic import or identify a reference owned by a
   * later semantic gate; every other absent name remains a capture refusal.
   * Projected consumers stay strict because projected placement ignores this
   * fact entirely.
   */
  readonly retainedSourceReferenceDisposition?: (
    fact: RetainedSourceReferenceFact,
  ) => RetainedSourceReferenceDisposition | undefined;
}

export interface RetainedSourceReferenceFact {
  readonly modulePath: string;
  readonly owner: DeclKey;
  readonly ownerKind: string;
  readonly ownerExported: boolean;
  readonly scope: ClosureDependencyScope;
  readonly reference: DeclarationReference;
}

export type RetainedSourceReferenceDisposition = "external-import" | "semantic-owner";

export type ClosureAnalysisProjectFacts = Readonly<
  Omit<PlanCapturesOptions, "isResolvedImportLocal" | "solidPrimitiveImportFacts"> &
    Pick<ClosureLexicalEnvironment, "retainedSourceReferenceDisposition" | "isProjectedAmbientName">
>;

/** Build one seam-independent environment from authenticated project facts. */
export function closureAnalysisEnvironmentAt(
  declIndex: DeclIndex,
  modulePath: string,
  site: Pick<CaptureSite, "handlerSite" | "templateBindings">,
  facts: ClosureAnalysisProjectFacts,
): ClosureLexicalEnvironment {
  const isResolvedImportLocal = facts.isResolvedImportLocalByModule?.get(modulePath);
  const solidPrimitiveImportFacts = facts.solidPrimitiveImportFactsByModule?.get(modulePath);
  return Object.freeze({
    declIndex,
    ...(site.handlerSite === undefined ? {} : { handlerSite: site.handlerSite }),
    ...(site.templateBindings === undefined ? {} : { templateBindings: site.templateBindings }),
    ...(facts.retainedSourceReferenceDisposition === undefined
      ? {}
      : {
          retainedSourceReferenceDisposition: facts.retainedSourceReferenceDisposition,
        }),
    ...(facts.isCapabilityNamespace === undefined
      ? {}
      : { isCapabilityNamespace: facts.isCapabilityNamespace }),
    ...(facts.isProjectedAmbientName === undefined
      ? {}
      : { isProjectedAmbientName: facts.isProjectedAmbientName }),
    ...(isResolvedImportLocal === undefined ? {} : { isResolvedImportLocal }),
    ...(facts.isResolvedImportLocalByModule === undefined
      ? {}
      : { isResolvedImportLocalByModule: facts.isResolvedImportLocalByModule }),
    ...(solidPrimitiveImportFacts === undefined ? {} : { solidPrimitiveImportFacts }),
    ...(facts.solidPrimitiveImportFactsByModule === undefined
      ? {}
      : { solidPrimitiveImportFactsByModule: facts.solidPrimitiveImportFactsByModule }),
    ...(facts.isNativeRouterQueryTarget === undefined
      ? {}
      : { isNativeRouterQueryTarget: facts.isNativeRouterQueryTarget }),
    ...(facts.isNativeRouterActionTarget === undefined
      ? {}
      : { isNativeRouterActionTarget: facts.isNativeRouterActionTarget }),
    ...(facts.isNativeRouterActionInvokerTarget === undefined
      ? {}
      : { isNativeRouterActionInvokerTarget: facts.isNativeRouterActionInvokerTarget }),
  });
}

export interface AnalyzeClosureInput {
  readonly occurrence: CanonicalClosureOccurrence;
  readonly environment: ClosureLexicalEnvironment;
  readonly placement: ClosureExecutorPlacement;
  /**
   * Retained-source analysis follows no call into a helper of another module: an imported
   * callable binds as its export, and its body is its own module's to admit. Capture admission
   * sets it, so a module's verdict reads only the module and its imports' export surface.
   */
  readonly stopAtModuleBoundary?: boolean;
}

type ClosureAnalysisUserReason = "unresolved-ref" | "handler-shape";

export type ClosureAnalysisDiagnostic =
  | Readonly<{
      code: "KST_INLINE_HANDLER_INVALID";
      fault: "user";
      reason: ClosureAnalysisUserReason;
      name?: string;
      repair: Readonly<{
        id: "fix-lifted-node";
        params: Readonly<{
          reason: ClosureAnalysisUserReason;
          name?: string;
        }>;
      }>;
    }>
  | Readonly<{
      code: "KST_INLINE_HANDLER_ID_MISMATCH";
      fault: "system";
      reason: "provenance-mismatch";
      repair: Readonly<{
        id: "report-system-fault";
        params: Readonly<{ reason: "provenance-mismatch" }>;
      }>;
    }>;

export type ClosureAnalysisResult =
  | Readonly<{
      status: "refused";
      occurrence: CanonicalClosureOccurrence;
      diagnostic: ClosureAnalysisDiagnostic;
    }>
  | Readonly<{
      status: "admitted";
      disposition: "retained-compiled";
      occurrence: CanonicalClosureOccurrence;
      authority: AmbientAuthorityPolicy;
      dependencies: readonly ResolvedClosureDependency[];
      reachedCallables: readonly CanonicalClosureOccurrence[];
      deferredSemanticReferences: readonly DeclarationReference[];
    }>
  | Readonly<{
      status: "admitted";
      disposition: "projected";
      occurrence: CanonicalClosureOccurrence;
      authority: AmbientAuthorityPolicy;
      dependencies: readonly ResolvedClosureDependency[];
      reachedCallables: readonly CanonicalClosureOccurrence[];
      deferredSemanticReferences: readonly DeclarationReference[];
      plan: CapturePlan;
    }>;

function frozenOccurrence(occurrence: CanonicalClosureOccurrence): CanonicalClosureOccurrence {
  return Object.freeze({
    owner: Object.freeze({ ...occurrence.owner }),
    occurrencePath: Object.freeze([...occurrence.occurrencePath]),
    role: occurrence.role,
  });
}

function userDiagnostic(
  occurrence: CanonicalClosureOccurrence,
  reason: ClosureAnalysisUserReason,
  name?: string,
): ClosureAnalysisResult {
  return Object.freeze({
    status: "refused",
    occurrence,
    diagnostic: Object.freeze({
      code: "KST_INLINE_HANDLER_INVALID",
      fault: "user",
      reason,
      ...(name === undefined ? {} : { name }),
      repair: Object.freeze({
        id: "fix-lifted-node",
        params: Object.freeze({ reason, ...(name === undefined ? {} : { name }) }),
      }),
    }),
  });
}

function provenanceDiagnostic(occurrence: CanonicalClosureOccurrence): ClosureAnalysisResult {
  return Object.freeze({
    status: "refused",
    occurrence,
    diagnostic: Object.freeze({
      code: "KST_INLINE_HANDLER_ID_MISMATCH",
      fault: "system",
      reason: "provenance-mismatch",
      repair: Object.freeze({
        id: "report-system-fault",
        params: Object.freeze({ reason: "provenance-mismatch" }),
      }),
    }),
  });
}

/** Whether `index` names a stored child of `node` (child-index paths are raw indexes). */
const hasChildAt = (node: DeclNode, index: number): boolean =>
  Number.isSafeInteger(index) && index >= 0 && index < childCount(node);

const CALLABLE_OCCURRENCE_KINDS: ReadonlySet<string> = new Set([
  "Arrow",
  "ComponentDecl",
  "FuncDecl",
  "FunctionExpr",
  "InlineServerCallableDecl",
]);

/** An inline server function is callable in either split form (its own split kind). */
const isCallableOccurrence = (node: DeclNode): boolean =>
  CALLABLE_OCCURRENCE_KINDS.has(node.kind) || InlineServerFunction.is(node);

function roleAtOccurrence(occurrence: DeclNode): ClosureRole {
  return isCallableOccurrence(occurrence) ? "callable" : "read";
}

function isReadExpression(node: DeclNode): boolean {
  return (
    node.kind === "PropRead" ||
    (KIND_SET.has(node.kind) &&
      KIND_CLASS[node.kind as NormKind] === "expr" &&
      !isCallableOccurrence(node))
  );
}

/**
 * A closed expression has no free declaration reference, so its exact source
 * slot has to authenticate the caller's `read` role. Canonical JSX owns two
 * such slots: an Attr value and a non-structural Element/Fragment child.
 * A declaration initializer is likewise an exact authored value slot: a JSX
 * reference to a closed array of callback values traces back to this node.
 */
function isCanonicalRetainedReadSlot(
  root: DeclNode,
  occurrencePath: readonly number[],
  occurrence: DeclNode,
): boolean {
  if (!isReadExpression(occurrence) || occurrencePath.length === 0) return false;
  const childIndex = occurrencePath[occurrencePath.length - 1]!;
  const parentPath = occurrencePath.slice(0, -1);
  const parent = nodeAtPath(root, parentPath);
  if (
    parent === undefined ||
    !hasChildAt(parent, childIndex) ||
    childAt(parent, childIndex) !== occurrence
  ) {
    return false;
  }
  if (VarDecl.is(parent) && childIndex === VarDecl.slots.init) return true;
  if (Element.is(parent)) return childIndex >= Element.contentChildSlot(parent, 0);
  if (parent.kind === "Fragment") return true;
  const isAttrValue =
    (Attr.is(parent) && childIndex === Attr.slots.value) ||
    (SpreadAttr.is(parent) && childIndex === SpreadAttr.slots.value);
  if (!isAttrValue) return false;
  // The owning Element is the nearest Element ancestor; the attribute's path below it is
  // `Element.attrPath` (including the `AttrList` step).
  for (let depth = parentPath.length - 1; depth >= 0; depth -= 1) {
    const element = nodeAtPath(root, parentPath.slice(0, depth));
    if (element === undefined || !Element.is(element)) continue;
    const relative = parentPath.slice(depth);
    for (let index = 0; index < Element.attrCount(element); index += 1) {
      const path = Element.attrPath(element, index);
      if (path.length === relative.length && path.every((step, at) => step === relative[at])) {
        return Element.attr(element, index) === parent;
      }
    }
    return false;
  }
  return false;
}

function declaredAuthority(node: DeclNode): AmbientAuthorityPolicy {
  return ambientAuthorityPolicyForTop(node);
}

function authorityAtOccurrence(
  root: DeclNode,
  occurrencePath: readonly number[],
): AmbientAuthorityPolicy | undefined {
  let authority = declaredAuthority(root);
  let current = root;
  for (const index of occurrencePath) {
    if (!hasChildAt(current, index)) return undefined;
    current = childAt(current, index);
    if (InlineServerCallableDecl.is(current) || InlineServerFunction.is(current)) {
      authority = "server-module-permissive";
    } else if (authority === "compiled-client-open" && current.kind === "FuncDecl") {
      const nested = declaredAuthority(current);
      if (nested === "server-module-permissive") authority = nested;
    }
  }
  return authority;
}

function callableForBinding(
  root: DeclNode,
  bindingPath: readonly number[],
): { readonly node: DeclNode; readonly occurrencePath: readonly number[] } | undefined {
  const binding = nodeAtPath(root, bindingPath);
  if (
    binding?.kind === "FuncDecl" ||
    binding?.kind === "Arrow" ||
    binding?.kind === "FunctionExpr"
  ) {
    return { node: binding, occurrencePath: bindingPath };
  }
  if (bindingPath.length === 0) {
    if (!VarDecl.is(root) || !Ident.is(VarDecl.target(root))) return undefined;
    const initializer = VarDecl.init(root);
    return initializer?.kind === "Arrow" || initializer?.kind === "FunctionExpr"
      ? { node: initializer, occurrencePath: Object.freeze([VarDecl.slots.init]) }
      : undefined;
  }
  const declarationPath = bindingPath.slice(0, -1);
  const declaration = nodeAtPath(root, declarationPath);
  if (
    declaration === undefined ||
    !VarDecl.is(declaration) ||
    !Ident.is(VarDecl.target(declaration)) ||
    bindingPath[bindingPath.length - 1] !== VarDecl.slots.target
  )
    return undefined;
  const initializer = VarDecl.init(declaration);
  return initializer?.kind === "Arrow" || initializer?.kind === "FunctionExpr"
    ? {
        node: initializer,
        occurrencePath: Object.freeze([...declarationPath, VarDecl.slots.init]),
      }
    : undefined;
}

function lexicalTarget(
  owner: DeclKey,
  parentPath: readonly number[],
  binding: LexicalBindingOccurrence,
): ClosureLexicalTarget {
  return Object.freeze({
    kind: "lexical",
    owner: Object.freeze({ ...owner }),
    occurrencePath: Object.freeze([...parentPath, ...binding.occurrencePath]),
    ...(binding.atomIndex === undefined ? {} : { atomIndex: binding.atomIndex }),
    localName: binding.name,
    bindingKind: binding.bindingKind,
  });
}

/** The bindings visible at one occurrence, resolved by name on demand. */
interface LexicalBinderLookup {
  get(name: string): ClosureLexicalTarget | undefined;
}

/** Name index per occurrence list: the last binder of a name wins, as in a frame's Map. */
const lastBinderIndexes = new WeakMap<
  readonly LexicalBindingOccurrence[],
  ReadonlyMap<string, LexicalBindingOccurrence>
>();

function lastBinderIndex(
  occurrences: readonly LexicalBindingOccurrence[],
): ReadonlyMap<string, LexicalBindingOccurrence> {
  let index = lastBinderIndexes.get(occurrences);
  if (index === undefined) {
    index = new Map(occurrences.map((binding) => [binding.name, binding]));
    lastBinderIndexes.set(occurrences, index);
  }
  return index;
}

/**
 * The lexical environment at `occurrencePath` below `root`: a name resolves to its binder in the
 * innermost scope frame that binds it. Frames are collected once; a name is resolved on its first
 * lookup, so an occurrence under a large scope costs its path depth, not that scope's size.
 */
function lexicalEnvironmentAt(
  root: DeclNode,
  owner: DeclKey,
  occurrencePath: readonly number[],
): LexicalBinderLookup | undefined {
  const frames: {
    readonly occurrences: readonly LexicalBindingOccurrence[];
    readonly parentPath: readonly number[];
  }[] = [];
  let current = root;
  for (let depth = 0; depth < occurrencePath.length; depth += 1) {
    const index = occurrencePath[depth]!;
    if (!hasChildAt(current, index)) return undefined;
    const occurrences = lexicalBindingOccurrencesForChild(current, index);
    if (occurrences.length !== 0)
      frames.push({ occurrences, parentPath: occurrencePath.slice(0, depth) });
    current = childAt(current, index);
  }
  const resolved = new Map<string, ClosureLexicalTarget | undefined>();
  return {
    get(name) {
      if (resolved.has(name)) return resolved.get(name);
      let target: ClosureLexicalTarget | undefined;
      for (let frame = frames.length - 1; frame >= 0 && target === undefined; frame -= 1) {
        const binding = lastBinderIndex(frames[frame]!.occurrences).get(name);
        if (binding !== undefined)
          target = lexicalTarget(owner, frames[frame]!.parentPath, binding);
      }
      resolved.set(name, target);
      return target;
    },
  };
}

function siteFor(
  owner: DeclKey,
  ownerKind: string,
  environment: ClosureLexicalEnvironment,
  includeUseSite: boolean,
): CaptureSite {
  return Object.freeze({
    modulePath: owner.modulePath,
    ...(ownerKind === "ComponentDecl" ? { component: owner } : {}),
    ...(!includeUseSite || environment.handlerSite === undefined
      ? {}
      : { handlerSite: environment.handlerSite }),
    ...(!includeUseSite || environment.templateBindings === undefined
      ? {}
      : { templateBindings: environment.templateBindings }),
  });
}

function planOptions(environment: ClosureLexicalEnvironment): PlanCapturesOptions {
  const {
    declIndex: _declIndex,
    handlerSite: _handlerSite,
    templateBindings: _templateBindings,
    retainedSourceReferenceDisposition: _retainedSourceReferenceDisposition,
    ...options
  } = environment;
  return options;
}

function dependencyKey(dependency: ResolvedClosureDependency): string {
  const scope =
    dependency.scope === "occurrence"
      ? ""
      : `${canonicalDeclKey(dependency.scope.helper.owner)}\0${dependency.scope.helper.occurrencePath.join(".")}`;
  return JSON.stringify([
    scope,
    dependency.reference.name,
    dependency.reference.kind,
    dependency.reference.path,
    dependency.reference.occurrencePath,
  ]);
}

/**
 * Resolve one canonical closure occurrence before an executor materializes it.
 * Retained compiled source consumes binding facts only; projected execution
 * additionally has to satisfy the existing strict capture-plan contract. The
 * result is frozen through, as the memo shares it.
 */
export function analyzeClosure(input: AnalyzeClosureInput): ClosureAnalysisResult {
  const occurrence = frozenOccurrence(input.occurrence);
  const record = input.environment.declIndex.decls.get(occurrence.owner);
  const indexedOwner = input.environment.declIndex.locals
    .get(occurrence.owner.modulePath)
    ?.get(occurrence.owner.localName);
  if (
    record === undefined ||
    indexedOwner === undefined ||
    canonicalDeclKey(indexedOwner) !== canonicalDeclKey(occurrence.owner) ||
    record.ownerPath !== occurrence.owner.modulePath
  ) {
    return provenanceDiagnostic(occurrence);
  }
  if (declarationLocalNames(record.declaration)[0] !== occurrence.owner.localName) {
    return provenanceDiagnostic(occurrence);
  }
  const root = record.declaration;
  const body = nodeAtPath(root, occurrence.occurrencePath);
  if (body === undefined) return provenanceDiagnostic(occurrence);
  if (roleAtOccurrence(body) !== occurrence.role) {
    return provenanceDiagnostic(occurrence);
  }
  const rootEnvironment = lexicalEnvironmentAt(root, occurrence.owner, occurrence.occurrencePath);
  if (rootEnvironment === undefined) return provenanceDiagnostic(occurrence);

  const authority = authorityAtOccurrence(record.declaration, occurrence.occurrencePath);
  if (authority === undefined) return provenanceDiagnostic(occurrence);
  const placement: ClosureExecutorPlacement =
    authority === "compiled-client-open" ? "retained-source" : "projected-runtime";
  const isEvaluatedServerModuleExport =
    occurrence.role === "callable" &&
    ((record.declaration.kind === "FuncDecl" && occurrence.occurrencePath.length === 0) ||
      (isServerModuleExport(record.declaration) &&
        serverModuleExportCallable(record.declaration) === body));
  if (input.placement !== placement) {
    return provenanceDiagnostic(occurrence);
  }

  const dependencies: ResolvedClosureDependency[] = [];
  const reachedCallables = new Map<string, CanonicalClosureOccurrence>();
  const deferredSemanticReferences: DeclarationReference[] = [];
  let sawReference = false;
  let refusal: ClosureAnalysisResult | undefined;

  type ClosureTraversalState = Readonly<{
    owner: DeclKey;
    lexical: LexicalBinderLookup;
    scope: ClosureDependencyScope;
    ownerKind: string;
    ownerExported: boolean;
  }>;
  type ClosureTraversalNode = Readonly<{
    body: DeclNode;
    state: ClosureTraversalState;
  }>;
  const resolveReference = (
    current: ClosureTraversalNode,
    reference: DeclarationReference,
  ): ClosureBindingResolution => {
    const { lexical, owner, ownerKind, scope } = current.state;
    const local = lexical.get(reference.name);
    if (local !== undefined) {
      return Object.freeze({
        status: "bound",
        layer: "lexical",
        origin: "local",
        target: local,
        namespace: "legal",
      });
    }
    const site = siteFor(owner, ownerKind, input.environment, scope === "occurrence");
    const usesRootModuleFacts = owner.modulePath === occurrence.owner.modulePath;
    const resolution = resolveBinding(
      {
        ...site,
        declIndex: input.environment.declIndex,
        ...(!usesRootModuleFacts || input.environment.isResolvedImportLocal === undefined
          ? {}
          : { isResolvedImportLocal: input.environment.isResolvedImportLocal }),
        ...(input.environment.isResolvedImportLocalByModule === undefined
          ? {}
          : { isResolvedImportLocalByModule: input.environment.isResolvedImportLocalByModule }),
        ...(!usesRootModuleFacts || input.environment.solidPrimitiveImportFacts === undefined
          ? {}
          : { solidPrimitiveImportFacts: input.environment.solidPrimitiveImportFacts }),
        ...(input.environment.solidPrimitiveImportFactsByModule === undefined
          ? {}
          : {
              solidPrimitiveImportFactsByModule:
                input.environment.solidPrimitiveImportFactsByModule,
            }),
      },
      reference.name,
    );
    if (reference.kind !== "prop-read" || resolution.status !== "absent") {
      return resolution;
    }
    return (
      resolveComponentPropReference(input.environment.declIndex, site.component, reference.name) ??
      resolution
    );
  };
  const freeCallKeysByBody = new WeakMap<DeclNode, ReadonlySet<string>>();
  const freeCallKey = (reference: DeclarationReference): string =>
    `${reference.name}\0${reference.occurrencePath.join(".")}`;
  const freeCallKeys = (current: ClosureTraversalNode): ReadonlySet<string> => {
    const existing = freeCallKeysByBody.get(current.body);
    if (existing !== undefined) return existing;
    const keys = new Set(
      declarationReferences(current.body, { mode: "construction" })
        .filter((reference) => reference.kind === "call")
        .map(freeCallKey),
    );
    freeCallKeysByBody.set(current.body, keys);
    return keys;
  };
  const isInsideRetainedSemanticOwnerCall = (
    current: ClosureTraversalNode,
    reference: DeclarationReference,
  ): boolean => {
    if (placement !== "retained-source") return false;
    for (let depth = 0; depth < reference.occurrencePath.length; depth += 1) {
      const ancestorPath = reference.occurrencePath.slice(0, depth);
      const childIndex = reference.occurrencePath[depth]!;
      const ancestor = nodeAtPath(current.body, ancestorPath);
      // Split kind: CollectionDecl cannot reach here (a closure body is a callable or a JSX read
      // slot; a collection declaration is a module-level const initializer, never one).
      const callee =
        ancestor !== undefined && Call.is(ancestor) && childIndex !== Call.slots.callee
          ? Call.callee(ancestor)
          : undefined;
      const name = callee !== undefined && Ident.is(callee) ? Ident.name(callee) : undefined;
      if (name === undefined) continue;
      const calleeReference: DeclarationReference = Object.freeze({
        kind: "call",
        name,
        path: Object.freeze([]),
        occurrencePath: Object.freeze([...ancestorPath, 0]),
      });
      if (!freeCallKeys(current).has(freeCallKey(calleeReference))) continue;
      if (resolveReference(current, calleeReference).status !== "absent") continue;
      if (
        input.environment.retainedSourceReferenceDisposition?.({
          modulePath: current.state.owner.modulePath,
          owner: current.state.owner,
          ownerKind: current.state.ownerKind,
          ownerExported: current.state.ownerExported,
          scope: current.state.scope,
          reference: calleeReference,
        }) === "semantic-owner"
      )
        return true;
    }
    return false;
  };
  walkDeclarationReferenceGraph<ClosureTraversalState, ClosureBindingResolution>(
    {
      body,
      state: {
        owner: occurrence.owner,
        lexical: rootEnvironment,
        scope: "occurrence",
        ownerKind: record.declKind,
        ownerExported: record.exported,
      },
    },
    {
      referenceOptions: { mode: "construction" },
      resolve: resolveReference,
      visit: ({ current, reference, resolution }) => {
        sawReference = true;
        const { owner, scope } = current.state;
        if (resolution.status === "absent") {
          const projectedRefusal: CapturePlanRefusal = Object.freeze({
            scope: scope === "occurrence" ? "lift" : { helper: scope.helper.owner },
            name: reference.name,
            reason: "unresolved-ref",
            resolution,
          });
          const resolvedImport =
            input.environment.isResolvedImportLocalByModule?.get(owner.modulePath)?.(
              reference.name,
            ) ??
            (owner.modulePath === occurrence.owner.modulePath &&
              input.environment.isResolvedImportLocal?.(reference.name) === true);
          const retainedSourceDisposition =
            placement === "retained-source"
              ? input.environment.retainedSourceReferenceDisposition?.({
                  modulePath: owner.modulePath,
                  owner,
                  ownerKind: current.state.ownerKind,
                  ownerExported: current.state.ownerExported,
                  scope,
                  reference,
                })
              : undefined;
          if (resolvedImport || retainedSourceDisposition === "external-import") {
            const importResolution: ClosureExternalImportResolution = Object.freeze({
              status: "bound",
              layer: "module-import",
              origin: "import",
              target: Object.freeze({
                kind: "external-import",
                modulePath: owner.modulePath,
                localName: reference.name,
              }),
              namespace: "legal",
            });
            dependencies.push(Object.freeze({ scope, reference, resolution: importResolution }));
            return;
          }
          // Injected-only code defers every capability namespace to the later ambient-authority
          // check. On the default tiers a capability namespace defers only when it is a server
          // global (`isProjectedAmbientName`): `process` in a `"use esm"` helper is judged by
          // placement later (KST_CLIENT_READS_PROCESS). Any other undeclared read is a global of the tier or
          // unbound, so no accepted module reads a name a later project export could bind (#1243).
          if (
            input.environment.isCapabilityNamespace?.(reference.name) === true &&
            (authority === "injected-only" ||
              input.environment.isProjectedAmbientName?.(reference.name) === true)
          ) {
            return;
          }
          if (
            placement === "projected-runtime" &&
            authority === "server-module-permissive" &&
            isEvaluatedServerModuleExport &&
            input.environment.isProjectedAmbientName?.(reference.name) === true
          ) {
            return;
          }
          if (
            authority === "compiled-client-open" &&
            isUnshadowedPinnedOpenClientAmbientRefusal(projectedRefusal)
          )
            return;
          if (
            placement === "retained-source" &&
            (retainedSourceDisposition === "semantic-owner" ||
              isInsideRetainedSemanticOwnerCall(current, reference) ||
              (occurrence.role === "read" &&
                scope === "occurrence" &&
                input.environment.handlerSite === undefined))
          ) {
            deferredSemanticReferences.push(
              Object.freeze({
                ...reference,
                path: Object.freeze([...reference.path]),
                occurrencePath: Object.freeze([...reference.occurrencePath]),
              }),
            );
            return;
          }
          refusal = userDiagnostic(occurrence, "unresolved-ref", reference.name);
          return { stop: true };
        }

        dependencies.push(Object.freeze({ scope, reference, resolution }));

        let helperOwner: DeclKey | undefined;
        let helperPath: readonly number[] | undefined;
        let helperNode: DeclNode | undefined;
        let helperKind: string | undefined;
        if (resolution.layer === "lexical") {
          helperOwner = resolution.target.owner;
          const helperRecord = input.environment.declIndex.decls.get(helperOwner);
          const helperRoot = helperRecord?.declaration;
          const callable =
            helperRoot === undefined
              ? undefined
              : callableForBinding(helperRoot, resolution.target.occurrencePath);
          helperPath = callable?.occurrencePath;
          helperNode = callable?.node;
          helperKind = helperRecord?.declKind;
        } else if (
          "capture" in resolution &&
          resolution.capture.status === "allowed" &&
          resolution.capture.kind === "function" &&
          isDeclTarget(resolution.target)
        ) {
          const helperRecord = input.environment.declIndex.decls.get(resolution.target);
          if (helperRecord !== undefined) {
            helperOwner = helperRecord.key;
            const callable = callableForBinding(helperRecord.declaration, Object.freeze([]));
            helperPath = callable?.occurrencePath;
            helperNode = callable?.node;
            helperKind = helperRecord.declKind;
          }
        }
        if (
          helperOwner === undefined ||
          helperPath === undefined ||
          helperNode === undefined ||
          (helperNode.kind !== "FuncDecl" &&
            helperNode.kind !== "Arrow" &&
            helperNode.kind !== "FunctionExpr") ||
          (input.stopAtModuleBoundary === true &&
            placement === "retained-source" &&
            helperOwner.modulePath !== occurrence.owner.modulePath)
        )
          return;
        const reached = frozenOccurrence({
          owner: helperOwner,
          occurrencePath: helperPath,
          role: "callable",
        });
        reachedCallables.set(canonicalClosureOccurrenceKey(reached), reached);
        const helperKey = `${canonicalDeclKey(helperOwner)}\0${helperPath.join(".")}`;
        const helperRecord = input.environment.declIndex.decls.get(helperOwner);
        const helperRoot = helperRecord?.declaration;
        if (helperRoot === undefined) {
          refusal = provenanceDiagnostic(occurrence);
          return { stop: true };
        }
        const helperLexical = lexicalEnvironmentAt(helperRoot, helperOwner, helperPath);
        if (helperLexical === undefined) {
          refusal = provenanceDiagnostic(occurrence);
          return { stop: true };
        }
        const helperAuthority = authorityAtOccurrence(helperRoot, helperPath);
        const helperPlacement =
          helperAuthority === undefined
            ? undefined
            : helperAuthority === "compiled-client-open"
              ? "retained-source"
              : "projected-runtime";
        // A reference may cross an executor boundary (for example, a client
        // event handler calling an exported server function). Record that
        // callable as reached so the canonical worklist analyzes it under its
        // own executor, but do not analyze its body using the caller's ambient
        // authority and capture rules.
        if (helperPlacement !== placement) return;
        return {
          descendants: [
            {
              key: helperKey,
              body: helperNode,
              state: {
                owner: helperOwner,
                lexical: helperLexical,
                scope: Object.freeze({
                  helper: Object.freeze({ owner: helperOwner, occurrencePath: helperPath }),
                }),
                ownerKind: helperKind ?? helperNode.kind,
                ownerExported: helperRecord?.exported ?? false,
              },
            },
          ],
        };
      },
    },
  );
  if (refusal !== undefined) return refusal;
  if (
    placement === "retained-source" &&
    occurrence.role === "read" &&
    !sawReference &&
    !isCanonicalRetainedReadSlot(root, occurrence.occurrencePath, body)
  ) {
    return provenanceDiagnostic(occurrence);
  }
  const orderedDependencies = dependencies.map((dependency) => ({
    dependency,
    key: dependencyKey(dependency),
  }));
  orderedDependencies.sort((left, right) => canonicalBytewiseCompare(left.key, right.key));

  const frozenDependencies = Object.freeze(orderedDependencies.map(({ dependency }) => dependency));
  const frozenReachedCallables = Object.freeze(
    [...reachedCallables.entries()]
      .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
      .map(([, occurrence]) => occurrence),
  );
  const frozenSemanticReferences = Object.freeze(deferredSemanticReferences);
  if (placement === "retained-source") {
    return Object.freeze({
      status: "admitted",
      disposition: "retained-compiled",
      occurrence,
      authority,
      dependencies: frozenDependencies,
      reachedCallables: frozenReachedCallables,
      deferredSemanticReferences: frozenSemanticReferences,
    });
  }

  if (authority === "server-module-permissive" && isEvaluatedServerModuleExport) {
    // The callable is evaluated in its authored server module. Module imports
    // and sibling bindings therefore remain ordinary ESM bindings; they are
    // not serialized closure captures. Nested function directives select the
    // injected-only policy above and still use the strict capture planner.
    return Object.freeze({
      status: "admitted",
      disposition: "projected",
      occurrence,
      authority,
      dependencies: frozenDependencies,
      reachedCallables: frozenReachedCallables,
      deferredSemanticReferences: frozenSemanticReferences,
      plan: Object.freeze({
        captures: Object.freeze([]),
        recipe: Object.freeze({
          helpers: Object.freeze([]),
          projections: Object.freeze([]),
          rewrites: Object.freeze([]),
        }),
        refusals: Object.freeze([]),
      }),
    });
  }

  const rawPlan = planCaptures(
    body,
    siteFor(occurrence.owner, record.declKind, input.environment, true),
    input.environment.declIndex,
    planOptions(input.environment),
  );
  const blocking = rawPlan.refusals.filter(
    (candidate) =>
      !(
        authority === "compiled-client-open" &&
        isUnshadowedPinnedOpenClientAmbientRefusal(candidate)
      ),
  );
  if (blocking[0] !== undefined) {
    const reason = blocking[0].reason === "handler-shape" ? "handler-shape" : "unresolved-ref";
    return userDiagnostic(occurrence, reason, blocking[0].name);
  }
  const plan: CapturePlan = Object.freeze({
    captures: rawPlan.captures,
    recipe: rawPlan.recipe,
    refusals: Object.freeze([]),
  });
  return Object.freeze({
    status: "admitted",
    disposition: "projected",
    occurrence,
    authority,
    dependencies: frozenDependencies,
    reachedCallables: frozenReachedCallables,
    deferredSemanticReferences: frozenSemanticReferences,
    plan,
  });
}
