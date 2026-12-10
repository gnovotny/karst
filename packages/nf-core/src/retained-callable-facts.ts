import { canonicalBytewiseCompare } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";

import {
  canonicalClosureOccurrenceKey,
  closureAnalysisEnvironmentAt,
  type CanonicalClosureOccurrence,
  type ClosureAnalysisProjectFacts,
  type ClosureAnalysisResult,
  type ClosureExecutorPlacement,
  type RetainedSourceReferenceFact,
} from "./closure-analysis";
import { analyzeClosureMemoizedV1 } from "./closure-analysis-memo";
import { escapedNestedCallableOccurrences, isRetainedCallableNode } from "./callable-occurrences";
import {
  buildDeclIndex,
  canonicalDeclKey,
  declarationLocalNames,
  isProjectSpecifier,
  resolvedImportLocalPredicate,
  solidPrimitiveImportFacts,
  type DeclIndex,
  type DeclImport,
  type DeclKey,
  type DeclExternalExport,
  type DeclModule,
  type DeclNode,
} from "./decl-index";
import { ambientAuthorityPolicyForTop } from "./executor-policy";
import {
  ArrayLit,
  Attr,
  Call,
  CollectionDecl,
  Element,
  InlineServerCallableDecl,
  InlineServerFunction,
  MethodProp,
  ObjectLit,
  Prop,
  SpreadAttr,
  VarDecl,
} from "./generated/nodes.gen";
import { childAt, childCount, isRuntimeChild, nodeAtPath, someRuntimeChild } from "./schema/walk";
import {
  lexicalBindingOccurrencesForChildren,
  type LexicalBindingOccurrence,
} from "./lexical-scope";
import { isDeclTarget } from "./resolve-binding";

export interface AdmittedCallableOccurrenceFact {
  readonly occurrence: CanonicalClosureOccurrence;
  readonly disposition: "retained-compiled";
}

/** Per-module shape consumed by an effects analyzer. */
export interface AdmittedCallableOccurrences {
  readonly modulePath: string;
  readonly facts: ReadonlyMap<string, AdmittedCallableOccurrenceFact>;
}

export interface CanonicalRetainedCallableProjectFile extends DeclModule {
  readonly imports: readonly {
    readonly local: string;
    readonly imported: string;
    readonly specifier: string;
    readonly resolved?: boolean;
  }[];
}

/**
 * Exact semantic roots supplied by an owning analysis such as native Router
 * operation correlation. Retained and projected claims are separate so one
 * cannot silently acquire the other's executor placement.
 */
export interface RetainedCallableSemanticRoots {
  readonly retained?: readonly CanonicalClosureOccurrence[];
  readonly projected?: readonly CanonicalClosureOccurrence[];
}

export type RetainedCallableProjectFacts = Readonly<
  Omit<
    ClosureAnalysisProjectFacts,
    "isResolvedImportLocalByModule" | "solidPrimitiveImportFactsByModule"
  >
>;

export interface DeriveRetainedCallableFactsInput {
  readonly files: readonly CanonicalRetainedCallableProjectFile[];
  /** Current exported declarations retained outside a partial project derivation. */
  readonly externalExports?: readonly DeclExternalExport[];
  /** Complete retained owner modules for resolving private siblings of external exports. */
  readonly supportFiles?: readonly CanonicalRetainedCallableProjectFile[];
  readonly projectFacts?: RetainedCallableProjectFacts;
  readonly semanticRoots?: RetainedCallableSemanticRoots;
  /**
   * The caller's declaration index over `files` plus `supportFiles`, with the `externalExports`
   * no support file owns. A caller that already built it passes it to skip a second build.
   */
  readonly index?: DeclIndex;
}

export type DerivedRetainedCallableFacts =
  | Readonly<{
      status: "refused";
      refusal: Extract<ClosureAnalysisResult, { readonly status: "refused" }>;
    }>
  | Readonly<{
      status: "admitted";
      /** All authenticated retained roots and their exact reached callables. */
      retainedClosures: ReadonlyMap<
        string,
        Extract<
          ClosureAnalysisResult,
          {
            readonly status: "admitted";
            readonly disposition: "retained-compiled";
          }
        >
      >;
      /** Projected roots are reported separately and never become facts. */
      projectedClosures: ReadonlyMap<
        string,
        Extract<
          ClosureAnalysisResult,
          {
            readonly status: "admitted";
            readonly disposition: "projected";
          }
        >
      >;
      /** Canonical project-wide occurrence ledger. */
      admittedCallableOccurrences: ReadonlyMap<string, AdmittedCallableOccurrenceFact>;
    }>;

interface Candidate {
  readonly occurrence: CanonicalClosureOccurrence;
  readonly claimedPlacement: ClosureExecutorPlacement;
  readonly handlerSite?: string;
  readonly traceInitializer: boolean;
  /** This callable produces a retained value, so its returned callable escapes. */
  readonly expandReturnedCallable: boolean;
  /**
   * Found only through a member of an object literal. Such an occurrence adds call evidence; it
   * was never a condition of admission, so one the analysis cannot place is left out instead of
   * refusing the ledger.
   */
  readonly evidenceOnly: boolean;
}

function placementAt(
  index: DeclIndex,
  occurrence: CanonicalClosureOccurrence,
): ClosureExecutorPlacement | undefined {
  const record = index.decls.get(occurrence.owner);
  if (record === undefined) return undefined;
  let authority = ambientAuthorityPolicyForTop(record.declaration);
  let current = record.declaration;
  for (const childIndex of occurrence.occurrencePath) {
    if (!Number.isSafeInteger(childIndex) || childIndex < 0 || childIndex >= childCount(current))
      return undefined;
    current = childAt(current, childIndex);
    if (InlineServerCallableDecl.is(current) || InlineServerFunction.is(current)) {
      authority = "server-module-permissive";
    } else if (authority === "compiled-client-open" && current.kind === "FuncDecl") {
      const nested = ambientAuthorityPolicyForTop(current);
      if (nested === "server-module-permissive") authority = nested;
    }
  }
  return authority === "compiled-client-open" ? "retained-source" : "projected-runtime";
}

/**
 * Runtime-analysis walk: a value below a type edge never runs. An inline server function's client
 * value is its server reference and its body runs on the server, whatever the body names, so it
 * carries no retained callable; server-operation admission owns it.
 */
function canCarryCallable(node: DeclNode): boolean {
  if (InlineServerFunction.is(node)) return false;
  if (isRetainedCallableNode(node)) return true;
  if (
    node.kind === "Ident" ||
    node.kind === "PropRead" ||
    Call.is(node) ||
    CollectionDecl.is(node) ||
    node.kind === "OptionalChain"
  )
    return true;
  if (
    node.kind === "Element" ||
    node.kind === "Fragment" ||
    node.kind === "JsxText" ||
    (node.kind.endsWith("Lit") && childCount(node) === 0) ||
    node.kind === "Missing" ||
    node.kind === "TypeAnn"
  )
    return false;
  return someRuntimeChild(node, canCarryCallable);
}

/** The callable a module declaration binds as a whole, if any. */
function declaredCallable(declaration: DeclNode): DeclNode | undefined {
  if (declaration.kind === "FuncDecl") return declaration;
  if (!VarDecl.is(declaration)) return undefined;
  const initializer = VarDecl.init(declaration);
  return initializer !== undefined && isRetainedCallableNode(initializer) ? initializer : undefined;
}

/**
 * Whether replacing a changed module declaration `before` with `after` can give a closure of
 * another module, its own source unchanged, a retained row it did not reach before: `const label =
 * "x"` read as `title={label}` becoming `() => "x"`. A callable that stays a callable with the same
 * authority is reached exactly as it was; a value `after` cannot carry a callable through is reached
 * by nothing.
 */
export function changedDeclarationMayGainRetainedRow(before: DeclNode, after: DeclNode): boolean {
  if (declaredCallable(after) === undefined) {
    const initializer = VarDecl.is(after) ? VarDecl.init(after) : undefined;
    if (initializer === undefined || !canCarryCallable(initializer)) return false;
  }
  return (
    declaredCallable(before) === undefined ||
    declaredCallable(after) === undefined ||
    ambientAuthorityPolicyForTop(before) !== ambientAuthorityPolicyForTop(after)
  );
}

/** The value an object literal holds at the static key `key`; undefined unless every key is static. */
function literalMember(
  literal: { readonly owner: DeclKey; readonly path: readonly number[]; readonly node: DeclNode },
  key: string,
):
  | { readonly owner: DeclKey; readonly path: readonly number[]; readonly node: DeclNode }
  | undefined {
  if (!ObjectLit.is(literal.node)) return undefined;
  let found: { readonly path: readonly number[]; readonly node: DeclNode } | undefined;
  const properties = ObjectLit.properties(literal.node);
  for (let index = 0; index < properties.length; index += 1) {
    const property = properties[index]!;
    // A later property of the same key replaces an earlier one, as at run time.
    if (Prop.is(property)) {
      if (Prop.key(property) === key)
        found = { path: [index, Prop.slots.value], node: Prop.value(property) };
    } else if (MethodProp.is(property)) {
      if (MethodProp.key(property) === key) {
        found = { path: [index, MethodProp.slots.method], node: MethodProp.method(property) };
      }
    } else {
      return undefined;
    }
  }
  return found === undefined
    ? undefined
    : {
        owner: literal.owner,
        path: Object.freeze([...literal.path, ...found.path]),
        node: found.node,
      };
}

/** Runtime-analysis walk. */
function containsJsx(node: DeclNode): boolean {
  return node.kind === "Element" || node.kind === "Fragment" || someRuntimeChild(node, containsJsx);
}

function occurrenceOf(
  owner: DeclKey,
  path: readonly number[],
  node: DeclNode,
): CanonicalClosureOccurrence {
  return Object.freeze({
    owner: Object.freeze({ ...owner }),
    occurrencePath: Object.freeze([...path]),
    role: isRetainedCallableNode(node) ? "callable" : "read",
  });
}

interface ScanCandidateOptions {
  readonly claimedPlacement?: ClosureExecutorPlacement;
  readonly handlerSite?: string;
  readonly traceInitializer?: boolean;
  readonly expandReturnedCallable?: boolean;
}
interface ScannedContainer {
  readonly owner: DeclKey;
  readonly node: DeclNode;
  readonly path: readonly number[];
  readonly callableBindings: ReadonlyMap<string, ScannedContainer | null>;
}
interface ScanSink {
  readonly candidate: (
    owner: DeclKey,
    path: readonly number[],
    node: DeclNode,
    options?: ScanCandidateOptions,
  ) => void;
  readonly container: (
    owner: DeclKey,
    path: readonly number[],
    node: DeclNode,
    callableBindings: ReadonlyMap<string, ScannedContainer | null>,
  ) => void;
}
type ScanEffect =
  | {
      readonly kind: "candidate";
      readonly occurrence: CanonicalClosureOccurrence;
      readonly options?: ScanCandidateOptions;
    }
  | {
      readonly kind: "container";
      readonly owner: DeclKey;
      readonly path: readonly number[];
      readonly node: DeclNode;
      readonly callableBindings: ReadonlyMap<string, ScannedContainer | null>;
    };
/**
 * Recorded effects of scanning a container node without enclosing bindings, by owner key and path.
 * NF nodes are immutable after construction (as MODULE_DECL_RECORDS also assumes), so a node's
 * scan is a function of the node, owner key and path.
 */
const CONTAINER_SCANS = new WeakMap<DeclNode, Map<string, readonly ScanEffect[]>>();

function primaryRecords(index: DeclIndex) {
  return [...index.decls.values()]
    .filter((record) => declarationLocalNames(record.declaration)[0] === record.localName)
    .sort((left, right) =>
      canonicalBytewiseCompare(canonicalDeclKey(left.key), canonicalDeclKey(right.key)),
    );
}

/**
 * Derive the canonical retained-callable ledger from an admitted NF project.
 *
 * Root discovery follows authenticated value positions, not producer names:
 * retained JSX values and exact semantic-owner roots are traced through
 * lexical aliases, factory initializers and the non-computed members of
 * visible `const` object literals (`api.save` where `const api = { save }`). JSX nested below a callable is
 * still scanned for retained attribute values, but the enclosing ordinary
 * call argument is owned by its semantic analyzer and is not inferred as a
 * retained root here.
 * Expansion is occurrence-based and static; no initializer or callback
 * executes. Any discovered refusal stops the whole result, so callers cannot
 * consume a partial authority ledger. A closure's analysis is reused while
 * everything it read holds (`analyzeClosureMemoizedV1`), so a derivation
 * analyzes only the closures an edit or a caller's differing facts reach.
 */
export function deriveRetainedCallableFacts(
  input: DeriveRetainedCallableFactsInput,
): DerivedRetainedCallableFacts {
  workCount("nf-core.retained-callables.derivations");
  const files = [...input.files].sort((left, right) =>
    canonicalBytewiseCompare(left.path, right.path),
  );
  const supportFiles = [...(input.supportFiles ?? [])].sort((left, right) =>
    canonicalBytewiseCompare(left.path, right.path),
  );
  const supportPaths = new Set(supportFiles.map((file) => file.path));
  const index =
    input.index ??
    buildDeclIndex(
      [...files, ...supportFiles],
      (input.externalExports ?? []).filter((row) => !supportPaths.has(row.modulePath)),
    );
  const rootPaths = new Set(files.map((file) => file.path));
  const externalRootKeys = new Set(
    (input.externalExports ?? []).map((row) =>
      canonicalDeclKey({ modulePath: row.modulePath, localName: row.localName }),
    ),
  );
  const importsByModule = new Map<string, readonly DeclImport[]>(
    [...files, ...supportFiles].map((file) => [file.path, file.imports] as const),
  );
  for (const external of input.externalExports ?? []) {
    if (external.imports !== undefined && !importsByModule.has(external.modulePath)) {
      importsByModule.set(external.modulePath, external.imports);
    }
  }
  const resolvedImports = new Map<string, (name: string) => boolean>();
  const solidImports = new Map<string, NonNullable<ReturnType<typeof solidPrimitiveImportFacts>>>();
  for (const [modulePath, imports] of importsByModule) {
    const resolved = resolvedImportLocalPredicate(imports);
    if (resolved !== undefined) resolvedImports.set(modulePath, resolved);
    const solid = solidPrimitiveImportFacts(imports);
    if (solid !== undefined) solidImports.set(modulePath, solid);
  }
  const retainedSourceReferenceDisposition = (fact: RetainedSourceReferenceFact) => {
    const owned = input.projectFacts?.retainedSourceReferenceDisposition?.(fact);
    if (owned !== undefined) return owned;
    const imported = importsByModule
      .get(fact.modulePath)
      ?.find(
        (binding) =>
          binding.local === fact.reference.name &&
          binding.specifier !== undefined &&
          !isProjectSpecifier(binding.specifier),
      );
    return imported === undefined ? undefined : ("external-import" as const);
  };
  const projectFacts: ClosureAnalysisProjectFacts = Object.freeze({
    ...input.projectFacts,
    isResolvedImportLocalByModule: resolvedImports,
    solidPrimitiveImportFactsByModule: solidImports,
    retainedSourceReferenceDisposition,
  });
  /**
   * Evidence-only occurrences leave every unbound name to its own gate. Whether one is recorded
   * then depends on the source alone, so each derivation of one project records the same rows
   * whatever name facts its caller supplies.
   */
  const evidenceProjectFacts: ClosureAnalysisProjectFacts = Object.freeze({
    ...projectFacts,
    retainedSourceReferenceDisposition: (fact: RetainedSourceReferenceFact) =>
      retainedSourceReferenceDisposition(fact) ?? ("semantic-owner" as const),
  });

  const pending = new Map<string, Candidate>();
  // Unprocessed pending keys, popped in canonical byte order. Each key enters once.
  const order: string[] = [];
  const pushOrder = (key: string): void => {
    let index = order.push(key) - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (canonicalBytewiseCompare(order[parent]!, key) <= 0) break;
      order[index] = order[parent]!;
      index = parent;
    }
    order[index] = key;
  };
  const popOrder = (): string | undefined => {
    const top = order[0];
    const last = order.pop();
    if (order.length === 0 || last === undefined) return top;
    let index = 0;
    while (true) {
      const left = 2 * index + 1;
      if (left >= order.length) break;
      const right = left + 1;
      const child =
        right < order.length && canonicalBytewiseCompare(order[right]!, order[left]!) < 0
          ? right
          : left;
      if (canonicalBytewiseCompare(last, order[child]!) <= 0) break;
      order[index] = order[child]!;
      index = child;
    }
    order[index] = last;
    return top;
  };
  interface RootContainer {
    readonly owner: DeclKey;
    readonly node: DeclNode;
    readonly path: readonly number[];
    readonly callableBindings: ReadonlyMap<string, RootContainer | null>;
  }
  const rootContainers: RootContainer[] = [];
  const rootContainerKeys = new Set<string>();
  const addRootContainer = (
    owner: DeclKey,
    path: readonly number[],
    node: DeclNode,
    callableBindings: ReadonlyMap<string, RootContainer | null>,
  ): void => {
    const key = `${canonicalDeclKey(owner)}\0${path.join(".")}`;
    if (rootContainerKeys.has(key)) return;
    rootContainerKeys.add(key);
    rootContainers.push(
      Object.freeze({
        owner,
        path: Object.freeze([...path]),
        node,
        callableBindings,
      }),
    );
  };

  /** Whether candidates added now are reached only through an object-literal member. */
  let evidenceOnly = false;
  /** Pending keys already analyzed. */
  const analyzed = new Set<string>();
  const addCandidate = (
    owner: DeclKey,
    path: readonly number[],
    node: DeclNode,
    options?: {
      readonly claimedPlacement?: ClosureExecutorPlacement;
      readonly handlerSite?: string;
      readonly traceInitializer?: boolean;
      readonly expandReturnedCallable?: boolean;
    },
  ): void => {
    const occurrence = occurrenceOf(owner, path, node);
    addOccurrenceCandidate(occurrence, options);
  };
  const addOccurrenceCandidate = (
    occurrence: CanonicalClosureOccurrence,
    options?: {
      readonly claimedPlacement?: ClosureExecutorPlacement;
      readonly handlerSite?: string;
      readonly traceInitializer?: boolean;
      readonly expandReturnedCallable?: boolean;
    },
  ): void => {
    const key = canonicalClosureOccurrenceKey(occurrence);
    const candidate: Candidate = Object.freeze({
      occurrence,
      claimedPlacement: options?.claimedPlacement ?? "retained-source",
      ...(options?.handlerSite === undefined ? {} : { handlerSite: options.handlerSite }),
      traceInitializer: options?.traceInitializer ?? false,
      expandReturnedCallable: options?.expandReturnedCallable ?? false,
      evidenceOnly,
    });
    const pendingKey = `${key}\0${candidate.claimedPlacement}`;
    const prior = pending.get(pendingKey);
    if (prior === undefined) {
      pending.set(pendingKey, candidate);
      pushOrder(pendingKey);
      return;
    }
    const required = prior.evidenceOnly && !candidate.evidenceOnly;
    if (
      required ||
      (!prior.traceInitializer && candidate.traceInitializer) ||
      (!prior.expandReturnedCallable && candidate.expandReturnedCallable) ||
      (prior.handlerSite === undefined && candidate.handlerSite !== undefined)
    ) {
      pending.set(
        pendingKey,
        Object.freeze({
          ...candidate,
          ...(prior.handlerSite === undefined ? {} : { handlerSite: prior.handlerSite }),
          traceInitializer: prior.traceInitializer || candidate.traceInitializer,
          expandReturnedCallable: prior.expandReturnedCallable || candidate.expandReturnedCallable,
          evidenceOnly: prior.evidenceOnly && candidate.evidenceOnly,
        }),
      );
    }
    // An occurrence first met as evidence and now required is analyzed again as required, so
    // what it reaches is required too.
    if (required && analyzed.delete(pendingKey)) pushOrder(pendingKey);
  };

  const scanContainerInto = (
    sink: ScanSink,
    owner: DeclKey,
    root: DeclNode,
    rootPath: readonly number[],
    rootCallableBindings: ReadonlyMap<string, RootContainer | null>,
  ): void => {
    const callableBindingAt = (
      scope: DeclNode,
      scopePath: readonly number[],
      occurrencePath: readonly number[],
    ): RootContainer | null => {
      const direct = nodeAtPath(scope, occurrencePath);
      if (direct !== undefined && isRetainedCallableNode(direct)) {
        return {
          owner,
          node: direct,
          path: Object.freeze([...scopePath, ...occurrencePath]),
          callableBindings: new Map(),
        };
      }
      const declarationPath = occurrencePath.slice(0, -1);
      const declaration = nodeAtPath(scope, declarationPath);
      const initializer =
        declaration !== undefined && VarDecl.is(declaration)
          ? VarDecl.init(declaration)
          : undefined;
      return initializer !== undefined && isRetainedCallableNode(initializer)
        ? {
            owner,
            node: initializer,
            path: Object.freeze([...scopePath, ...declarationPath, VarDecl.slots.init]),
            callableBindings: new Map(),
          }
        : null;
    };
    /**
     * Any callable in a container may produce JSX, whether it is a callback
     * (`items.map(item => <button ... />)`) or a local helper that nothing
     * reaches. Enter only its JSX descendants: the callable itself remains an
     * ordinary value, not a self-authenticating retained root. Scanning
     * unreached helpers keeps the ledger a superset of the JSX sites that
     * lifted-node admission visits.
     */
    const walkNestedJsx = (
      node: DeclNode,
      path: readonly number[],
      callableBindings: ReadonlyMap<string, RootContainer | null>,
    ): void => {
      if (node.kind === "Element" || node.kind === "Fragment") {
        walk(node, path, false, callableBindings);
        return;
      }
      const openedByChild = lexicalBindingOccurrencesForChildren(node);
      let scopedBindings: ReadonlyMap<string, RootContainer | null> | undefined;
      // Runtime-analysis walk: never below a type edge.
      for (let childIndex = 0; childIndex < childCount(node); childIndex += 1) {
        if (!isRuntimeChild(node, childIndex)) continue;
        const opened = openedByChild[childIndex]!;
        const childBindings =
          opened.length === 0
            ? callableBindings
            : (scopedBindings ??= bindingsForChild(node, path, callableBindings, opened));
        walkNestedJsx(childAt(node, childIndex), [...path, childIndex], childBindings);
      }
    };
    function bindingsForChild(
      node: DeclNode,
      path: readonly number[],
      callableBindings: ReadonlyMap<string, RootContainer | null>,
      opened: readonly LexicalBindingOccurrence[],
    ): ReadonlyMap<string, RootContainer | null> {
      if (opened.length === 0) return callableBindings;
      const childBindings = new Map(callableBindings);
      for (const binding of opened) {
        childBindings.set(binding.name, callableBindingAt(node, path, binding.occurrencePath));
      }
      return childBindings;
    }
    /**
     * Lifted-node admission admits a literal attribute value that contains JSX
     * leaf by leaf (`columns={[{ cell: (row) => <span /> }]}`), so each leaf
     * that can carry a callable is its own occurrence here as well.
     */
    function addStructuredLeaves(node: DeclNode, path: readonly number[]): void {
      if (node.kind === "Element" || node.kind === "Fragment") return;
      // Both split forms of an object property are walked: an object method's
      // FunctionExpr is a leaf, as a property value is.
      if (MethodProp.is(node)) {
        addStructuredLeaves(MethodProp.method(node), [...path, MethodProp.slots.method]);
        return;
      }
      if (Prop.is(node)) {
        addStructuredLeaves(Prop.value(node), [...path, Prop.slots.value]);
        return;
      }
      if (ArrayLit.is(node)) {
        ArrayLit.elements(node).forEach((child, index) =>
          addStructuredLeaves(child, [...path, index]),
        );
        return;
      }
      if (ObjectLit.is(node)) {
        ObjectLit.properties(node).forEach((child, index) =>
          addStructuredLeaves(child, [...path, index]),
        );
        return;
      }
      if (canCarryCallable(node)) sink.candidate(owner, path, node, { traceInitializer: true });
    }
    function walk(
      node: DeclNode,
      path: readonly number[],
      isRoot: boolean,
      callableBindings: ReadonlyMap<string, RootContainer | null>,
    ): void {
      if (!isRoot && isRetainedCallableNode(node)) {
        walkNestedJsx(node, path, callableBindings);
        return;
      }
      if (Element.is(node)) {
        const component = callableBindings.get(Element.tag(node));
        if (component !== undefined && component !== null) {
          sink.container(component.owner, component.path, component.node, callableBindings);
        }
        for (let attrIndex = 0; attrIndex < Element.attrCount(node); attrIndex += 1) {
          const child = Element.attr(node, attrIndex);
          const childPath = [...path, ...Element.attrPath(node, attrIndex)];
          let value: DeclNode;
          let valuePath: readonly number[];
          let attribute = "";
          if (Attr.is(child)) {
            value = Attr.value(child);
            valuePath = [...childPath, Attr.slots.value];
            attribute = Attr.name(child);
          } else if (SpreadAttr.is(child)) {
            value = SpreadAttr.value(child);
            valuePath = [...childPath, SpreadAttr.slots.value];
          } else {
            continue;
          }
          if (
            !/^on[A-Z]/.test(attribute) &&
            (value.kind === "ArrayLit" || value.kind === "ObjectLit") &&
            containsJsx(value)
          ) {
            addStructuredLeaves(value, valuePath);
          }
          if (canCarryCallable(value)) {
            sink.candidate(owner, valuePath, value, {
              traceInitializer: true,
              ...(!/^on[A-Z]/.test(attribute)
                ? {}
                : {
                    handlerSite: `jsx:${canonicalClosureOccurrenceKey(occurrenceOf(owner, path, node))}.${attribute}`,
                  }),
            });
          }
          // JSX-valued props are not callable roots, but their descendants
          // can retain handlers (for example an Errored fallback's Retry).
          walk(value, valuePath, false, callableBindings);
        }
        const visitChild = (child: DeclNode, childPath: readonly number[]): void => {
          if (child.kind === "Element" || child.kind === "Fragment") {
            walk(child, childPath, false, callableBindings);
          } else if (canCarryCallable(child)) {
            sink.candidate(owner, childPath, child, { traceInitializer: true });
            walk(child, childPath, false, callableBindings);
          } else if (containsJsx(child)) {
            // `{[<button onClick={...} />]}`: nothing here carries a callable, but its JSX can.
            walk(child, childPath, false, callableBindings);
          }
        };
        const ref = Element.ref(node);
        const refSlot = Element.refSlot(node);
        if (ref !== undefined && refSlot !== undefined) visitChild(ref, [...path, refSlot]);
        Element.content(node).forEach((child, index) =>
          visitChild(child, [...path, Element.contentChildSlot(node, index)]),
        );
        return;
      }
      const openedByChild = lexicalBindingOccurrencesForChildren(node);
      let scopedBindings: ReadonlyMap<string, RootContainer | null> | undefined;
      // Runtime-analysis walk: never below a type edge.
      for (let childIndex = 0; childIndex < childCount(node); childIndex += 1) {
        if (!isRuntimeChild(node, childIndex)) continue;
        const opened = openedByChild[childIndex]!;
        const childBindings =
          opened.length === 0
            ? callableBindings
            : (scopedBindings ??= bindingsForChild(node, path, callableBindings, opened));
        walk(childAt(node, childIndex), [...path, childIndex], false, childBindings);
      }
    }
    walk(root, rootPath, true, rootCallableBindings);
  };
  /**
   * A container's scan reads only its immutable NF node, its owner key and path, and pure node
   * predicates, so the effects of one without enclosing bindings are recorded once per node and
   * replayed in order, as the scan would have produced them.
   */
  const live: ScanSink = { candidate: addCandidate, container: addRootContainer };
  const scanContainer = (
    owner: DeclKey,
    root: DeclNode,
    rootPath: readonly number[],
    rootCallableBindings: ReadonlyMap<string, RootContainer | null>,
  ): void => {
    if (rootCallableBindings.size !== 0) {
      scanContainerInto(live, owner, root, rootPath, rootCallableBindings);
      return;
    }
    const key = `${canonicalDeclKey(owner)}\0${rootPath.join(".")}`;
    let byKey = CONTAINER_SCANS.get(root);
    let effects = byKey?.get(key);
    if (effects === undefined) {
      const recorded: ScanEffect[] = [];
      scanContainerInto(
        {
          candidate: (candidateOwner, path, node, options) =>
            recorded.push(
              Object.freeze({
                kind: "candidate",
                occurrence: occurrenceOf(candidateOwner, path, node),
                options,
              }),
            ),
          container: (containerOwner, path, node, callableBindings) =>
            recorded.push(
              Object.freeze({
                kind: "container",
                owner: containerOwner,
                path,
                node,
                callableBindings,
              }),
            ),
        },
        owner,
        root,
        rootPath,
        rootCallableBindings,
      );
      effects = Object.freeze(recorded);
      if (byKey === undefined) CONTAINER_SCANS.set(root, (byKey = new Map()));
      byKey.set(key, effects);
    }
    for (const effect of effects) {
      if (effect.kind === "candidate") addOccurrenceCandidate(effect.occurrence, effect.options);
      else addRootContainer(effect.owner, effect.path, effect.node, effect.callableBindings);
    }
  };

  for (const record of primaryRecords(index)) {
    if (!rootPaths.has(record.ownerPath) && !externalRootKeys.has(canonicalDeclKey(record.key)))
      continue;
    if (record.declaration.kind === "ComponentDecl") {
      addRootContainer(record.key, [], record.declaration, new Map());
      continue;
    }
    if (VarDecl.is(record.declaration)) {
      const initializer = VarDecl.init(record.declaration);
      if (initializer?.kind === "Element" || initializer?.kind === "Fragment") {
        addRootContainer(record.key, [VarDecl.slots.init], initializer, new Map());
      }
    }
  }
  for (let index = 0; index < rootContainers.length; index += 1) {
    const container = rootContainers[index]!;
    scanContainer(container.owner, container.node, container.path, container.callableBindings);
  }

  for (const occurrence of input.semanticRoots?.retained ?? []) {
    addOccurrenceCandidate(occurrence, {
      claimedPlacement: "retained-source",
      traceInitializer: true,
    });
  }
  for (const occurrence of input.semanticRoots?.projected ?? []) {
    addOccurrenceCandidate(occurrence, {
      claimedPlacement: "projected-runtime",
      traceInitializer: true,
    });
  }

  const retainedClosures = new Map<
    string,
    Extract<
      ClosureAnalysisResult,
      {
        readonly status: "admitted";
        readonly disposition: "retained-compiled";
      }
    >
  >();
  const projectedClosures = new Map<
    string,
    Extract<
      ClosureAnalysisResult,
      {
        readonly status: "admitted";
        readonly disposition: "projected";
      }
    >
  >();
  const admittedCallableOccurrences = new Map<string, AdmittedCallableOccurrenceFact>();

  type AdmittedClosure = Extract<ClosureAnalysisResult, { readonly status: "admitted" }>;
  interface TracedValue {
    readonly owner: DeclKey;
    readonly path: readonly number[];
    readonly node: DeclNode;
  }
  /**
   * The initializer of the `VarDecl` a dependency is bound to. `constant` says the declaration is
   * a `const`; `whole` says the name is the declaration's identifier target, so the initializer
   * is the name's own value and not a value the name is destructured from.
   */
  const boundInitializer = (
    dependency: AdmittedClosure["dependencies"][number],
  ): (TracedValue & { readonly constant: boolean; readonly whole: boolean }) | undefined => {
    if (dependency.resolution.status !== "bound") return undefined;
    const target = dependency.resolution.target;
    if ("kind" in target && target.kind === "lexical") {
      const ownerRecord = index.decls.get(target.owner);
      if (ownerRecord === undefined || target.occurrencePath.at(-1) !== VarDecl.slots.target)
        return undefined;
      const declarationPath = target.occurrencePath.slice(0, -1);
      const declaration = nodeAtPath(ownerRecord.declaration, declarationPath);
      if (declaration === undefined || !VarDecl.is(declaration)) return undefined;
      // An absent initializer (`Missing`) carries no callable.
      const initializer = VarDecl.init(declaration);
      return initializer === undefined
        ? undefined
        : {
            owner: target.owner,
            path: Object.freeze([...declarationPath, VarDecl.slots.init]),
            node: initializer,
            constant: VarDecl.declKind(declaration) === "const",
            whole: VarDecl.target(declaration).kind === "Ident",
          };
    }
    if (!isDeclTarget(target)) return undefined;
    const targetRecord = index.decls.get(target);
    if (targetRecord === undefined || !VarDecl.is(targetRecord.declaration)) return undefined;
    const initializer = VarDecl.init(targetRecord.declaration);
    // A destructuring declaration is owned by its first name (`const [n, setN] = …` by `n`).
    const owner = index.locals
      .get(targetRecord.key.modulePath)
      ?.get(declarationLocalNames(targetRecord.declaration)[0]!);
    return initializer === undefined || owner === undefined
      ? undefined
      : {
          owner,
          path: Object.freeze([VarDecl.slots.init]),
          node: initializer,
          constant: VarDecl.declKind(targetRecord.declaration) === "const",
          whole: VarDecl.target(targetRecord.declaration).kind === "Ident",
        };
  };
  const initializerFor = (result: AdmittedClosure): TracedValue | undefined => {
    if (result.occurrence.role !== "read") return undefined;
    const dependency = result.dependencies.find(
      (candidate) =>
        candidate.scope === "occurrence" &&
        candidate.reference.occurrencePath.length === 0 &&
        candidate.reference.path.length === 0,
    );
    return dependency === undefined ? undefined : boundInitializer(dependency);
  };
  /**
   * The values a closure reads through a non-computed member path of a visible object literal:
   * `api.save` or `api.save()` where `const api = { save }`, `{ save: handler }` or
   * `{ save: () => … }`. Only a `const` whose initializer is the literal is followed, and a
   * literal holding a spread or a computed key is not visible. Every other receiver (a call
   * result, a parameter, a prop, a reassigned binding) yields nothing here.
   */
  const literalMemberValues = (result: AdmittedClosure): readonly TracedValue[] => {
    const values: TracedValue[] = [];
    for (const dependency of result.dependencies) {
      if (dependency.reference.path.length === 0) continue;
      const bound = boundInitializer(dependency);
      // `const { api } = { api: …, press }` binds `api` to a member, not to the literal.
      if (bound === undefined || !bound.constant || !bound.whole) continue;
      let value: TracedValue | undefined = bound;
      for (const key of dependency.reference.path) {
        value = value === undefined ? undefined : literalMember(value, key);
        if (value === undefined) break;
      }
      // A function or a reference to one. A server function is owned by server-operation
      // admission and any other expression by its own evaluation site.
      if (
        value !== undefined &&
        (isRetainedCallableNode(value.node) || value.node.kind === "Ident")
      ) {
        values.push(value);
      }
    }
    return values;
  };

  while (true) {
    const pendingKey = popOrder();
    if (pendingKey === undefined) break;
    const candidate = pending.get(pendingKey)!;
    analyzed.add(pendingKey);
    evidenceOnly = candidate.evidenceOnly;
    const key = canonicalClosureOccurrenceKey(candidate.occurrence);
    const environment = closureAnalysisEnvironmentAt(
      index,
      candidate.occurrence.owner.modulePath,
      candidate.handlerSite === undefined ? {} : { handlerSite: candidate.handlerSite },
      candidate.evidenceOnly ? evidenceProjectFacts : projectFacts,
    );
    const result = analyzeClosureMemoizedV1({
      occurrence: candidate.occurrence,
      environment,
      placement: candidate.claimedPlacement,
    });
    if (result.status === "refused") {
      if (candidate.evidenceOnly) continue;
      return Object.freeze({ status: "refused", refusal: result });
    }
    if (result.disposition === "projected") {
      projectedClosures.set(key, result);
      continue;
    }
    retainedClosures.set(key, result);
    const record = index.decls.get(result.occurrence.owner);
    const callable =
      record === undefined
        ? undefined
        : nodeAtPath(record.declaration, result.occurrence.occurrencePath);
    if (callable !== undefined && isRetainedCallableNode(callable)) {
      admittedCallableOccurrences.set(
        key,
        Object.freeze({
          occurrence: result.occurrence,
          disposition: "retained-compiled",
        }),
      );
      scanContainer(result.occurrence.owner, callable, result.occurrence.occurrencePath, new Map());
      if (candidate.expandReturnedCallable) {
        for (const returned of escapedNestedCallableOccurrences(
          result.occurrence.owner,
          result.occurrence.occurrencePath,
          callable,
        )) {
          addOccurrenceCandidate(returned, {
            claimedPlacement: "retained-source",
          });
        }
      }
    }
    for (const reached of result.reachedCallables) {
      const reachedRecord = index.decls.get(reached.owner);
      const reachedNode =
        reachedRecord === undefined
          ? undefined
          : nodeAtPath(reachedRecord.declaration, reached.occurrencePath);
      if (reachedNode === undefined) {
        addCandidate(
          reached.owner,
          reached.occurrencePath,
          {
            kind: "Missing",
            atoms: [],
            children: [],
          },
          { claimedPlacement: "retained-source" },
        );
        continue;
      }
      addCandidate(reached.owner, reached.occurrencePath, reachedNode, {
        claimedPlacement: placementAt(index, reached) ?? "retained-source",
        expandReturnedCallable: candidate.traceInitializer && result.occurrence.role === "read",
      });
    }
    const trace = (value: TracedValue): void =>
      addCandidate(value.owner, value.path, value.node, {
        claimedPlacement:
          placementAt(index, occurrenceOf(value.owner, value.path, value.node)) ??
          "retained-source",
        traceInitializer: true,
      });
    const initializer = candidate.traceInitializer ? initializerFor(result) : undefined;
    if (initializer !== undefined && canCarryCallable(initializer.node)) trace(initializer);
    evidenceOnly = true;
    for (const value of literalMemberValues(result)) {
      // A member below a server-tier callable is that executor's own concern.
      if (
        placementAt(index, occurrenceOf(value.owner, value.path, value.node)) === "retained-source"
      )
        trace(value);
    }
  }

  return Object.freeze({
    status: "admitted",
    retainedClosures,
    projectedClosures,
    admittedCallableOccurrences,
  });
}

/** Deterministic per-module projection for one effects analysis. */
export function admittedCallableOccurrencesForModule(
  derived: Extract<DerivedRetainedCallableFacts, { readonly status: "admitted" }>,
  modulePath: string,
): AdmittedCallableOccurrences {
  return Object.freeze({
    modulePath,
    facts: new Map(
      [...derived.admittedCallableOccurrences]
        .filter(([, fact]) => fact.occurrence.owner.modulePath === modulePath)
        .sort(([left], [right]) => canonicalBytewiseCompare(left, right)),
    ),
  });
}
