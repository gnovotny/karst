/**
 * Native facts group c (docs/specs/nf-ir.md#native-facts): calls, argument sites,
 * server functions, action members, and the project's server roots.
 *
 * Two layers, as the rest of `native-facts.ts`:
 * - local: {@link NativeCallCollectorV1} records, during the module's one `walkBindingsV1` pass,
 *   each call's anchor, owner, callee spelling and argument occurrences with the scope chain there,
 *   each `.with` / `.onSubmit` / `.onSettled` member, and each server function;
 * - view: {@link resolveNativeCallFactsV1} resolves callees and arguments over the current project
 *   (`resolveValueV1`), and {@link nativeServerRootsV1} aggregates the server roots once per view.
 *
 * A `"use server"` module's exported `const` is itself a server value, as classification reads it
 * (`native-data-classification.ts`, whose `GET(...)` helper this shares).
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  bindingPathV1,
  nodeAtPath,
  resolveValueV1,
  type BindingV1,
  type DeclKey,
  type DeclNode,
  type ResolutionCacheV1,
  type ResolutionProjectV1,
  type ResolvedValueV1,
  type ScopeChainV1,
} from "@karst/nf-core";
import {
  Arrow,
  AsExpr,
  Call,
  ChainCall,
  ChainMember,
  ComponentDecl,
  CoreActionDecl,
  FuncDecl,
  FunctionExpr,
  Ident,
  InlineServerCallableDecl,
  InlineServerFunction,
  Member,
  Module,
  NonNull,
  OptionalChain,
  RouterActionDeclaration,
  RouterDeclaration,
  RouterQueryDeclaration,
  StrLit,
  VarDecl,
} from "@karst/nf-core/nodes";

import { explicitGetCallV1, isServerFunctionNodeV1, isServerValueV1 } from "./server-values";
import type { NativeTargetV1 } from "./native-facts";

const SOLID = "solid-js";
const ROUTER = "@solidjs/router";

const UNMANAGED_SOLID_EXPORTS: ReadonlySet<string> = new Set([
  "createMemo",
  "createProjection",
  "createOptimistic",
  "createOptimisticStore",
]);
const ROUTER_NATIVE_EXPORTS: ReadonlySet<string> = new Set([
  "action",
  "useAction",
  "useSubmissions",
  "defineRoutes",
  "defineRoute",
  // A file-pages root or a route table; group d reads its `routes`.
  "createRouter",
]);
/** Route construction from `@solidjs/router/fs`. */
const ROUTER_FS = "@solidjs/router/fs";
const ROUTER_FS_NATIVE_EXPORTS: ReadonlySet<string> = new Set(["fileRoutes", "defineFileRoute"]);
const ACTION_MEMBERS: ReadonlySet<string> = new Set(["with", "onSubmit", "onSettled"]);

export type NativeActionMemberNameV1 = "with" | "onSubmit" | "onSettled";

/** A call's package classification. `declaration`: the call is a declaration's whole initializer. */
export type NativeCallClassV1 =
  | {
      readonly kind: "query";
      readonly package: typeof ROUTER;
      readonly export: "query";
      readonly declaration: boolean;
      readonly queryKey: NativeQueryKeyV1;
    }
  | {
      readonly kind: "native";
      readonly package: string;
      readonly export: string;
      readonly declaration: boolean;
    }
  | {
      readonly kind: "unmanaged";
      readonly package: typeof SOLID;
      readonly export: string;
      readonly declaration: boolean;
    };

/** A Router query's key argument: a string literal, a `const` chain ending in one, or anything else. */
export type NativeQueryKeyV1 =
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "static-constant"; readonly value: string; readonly constant: string }
  | { readonly kind: "dynamic" };

/** What a call reaches: a query or Router action declaration, or a direct declaration reference. */
export interface NativeCallEdgeV1 {
  readonly kind: "query-read" | "action-call" | "direct-call";
  readonly target: NativeTargetV1;
}

/** A call with a native classification or an edge. */
export interface NativeCallV1 {
  /** The `Call`; for an optional call, the `OptionalChain` it ends (else its `ChainCall` segment). */
  readonly occurrence: readonly number[];
  readonly owner: readonly number[];
  /** Its owner returns it (a `return` reaches it through expressions, or an arrow's expression body). */
  readonly returned: boolean;
  readonly native: NativeCallClassV1 | null;
  readonly edge: NativeCallEdgeV1 | null;
}

/**
 * The modules other than its own whose NF one resolved row's resolution read: a call's callee,
 * source and query key (and its argument sites), or a value use's binding, through imports,
 * re-exports and `const` hops. Kept beside the row, which carries from view to view unchanged.
 */
const FACT_READS = new WeakMap<object, ReadonlySet<string>>();
const NO_FACT_READS: ReadonlySet<string> = Object.freeze(new Set<string>());

/** Record `row`'s resolution reads; the resolver calls it once, before the row is served. */
export function recordNativeFactReadsV1(row: object, reads: ReadonlySet<string>): void {
  if (reads.size > 0) FACT_READS.set(row, reads);
}

/** The modules other than its own a call or value-use row's resolution read (none recorded: empty). */
export function nativeFactReadsV1(row: object): ReadonlySet<string> {
  return FACT_READS.get(row) ?? NO_FACT_READS;
}

export type NativeArgumentRoleV1 = "server-callable" | "action" | "query-argument";

/** One argument of a native call correlated to the declaration the call consumes. */
export interface NativeArgumentSiteV1 {
  readonly call: readonly number[];
  readonly index: number;
  readonly occurrence: readonly number[];
  readonly role: NativeArgumentRoleV1;
  readonly target: NativeTargetV1;
}

/** A server function: a `"use server"` function, an inline server function, or a `server-export` `const`. */
export interface NativeServerFunctionV1 {
  /** The function node; for a `server-export` `const`, its `VarDecl`. */
  readonly occurrence: readonly number[];
  /** `named`: top-level declaration or `server-export` `const`; `inline` otherwise. */
  readonly form: "named" | "inline";
  readonly name: string | null;
  /** A Router `query` or `action` call anywhere in the project names it as its source. */
  readonly usedByNativeCall: boolean;
}

/** `.with` / `.onSubmit` / `.onSettled` (called or not) on a Router action. */
export interface NativeActionMemberV1 {
  /** The call when the member is called, else the `Member`. */
  readonly occurrence: readonly number[];
  readonly member: NativeActionMemberNameV1;
  /** The action declaration, or the inline `action(...)` call. */
  readonly target: NativeTargetV1;
}

/** A named server function a transport is compiled for, with the first use that roots it. */
export interface NativeServerRootV1 {
  readonly key: DeclKey;
  readonly use: { readonly path: string; readonly occurrence: readonly number[] };
}

/** The project's server roots, one aggregate per view. */
export interface NativeServerRootsV1 {
  /** Router `action` sources and direct calls from client code. */
  readonly invocation: readonly NativeServerRootV1[];
  /** Router `query` sources. */
  readonly query: readonly NativeServerRootV1[];
  /** Whether a Router `query` or `action` call names the server function at `occurrence` of `path`. */
  usedByNativeCall(path: string, occurrence: readonly number[]): boolean;
}

// ---------------------------------------------------------------------------------------------
// Local layer

interface LocalCalleeV1 {
  /** The callee looked through `as`/`!`, spelled `name` or `name.member`; a chain call's base when `member` is set. */
  readonly occurrence: readonly number[];
  /** A chain call `base?.member(...)`: the member read on the base. */
  readonly member?: string;
}

interface LocalCallV1 {
  readonly occurrence: readonly number[];
  readonly owner: readonly number[];
  readonly returned: boolean;
  readonly declaration: boolean;
  readonly callee: LocalCalleeV1 | undefined;
  readonly args: readonly (readonly number[])[];
  /** The scope chain at the call: calls, members and casts open no scope, so also at its callee and arguments. */
  readonly chain: ScopeChainV1;
}

interface LocalActionMemberV1 {
  readonly occurrence: readonly number[];
  readonly member: NativeActionMemberNameV1;
  readonly object: readonly number[];
  readonly chain: ScopeChainV1;
}

type LocalServerFunctionV1 = Omit<NativeServerFunctionV1, "usedByNativeCall">;

/** One module's local group c facts. */
export interface NativeModuleCallFactsV1 {
  readonly calls: readonly LocalCallV1[];
  readonly actionMembers: readonly LocalActionMemberV1[];
  readonly serverFunctions: readonly LocalServerFunctionV1[];
}

/** What the module walk knows about the node it visits (the top of `stack`). */
export interface CallWalkContextV1 {
  /** `stack[i]` is the node at `path.slice(0, i + 1)`; the visited node is last. */
  readonly stack: readonly DeclNode[];
  /** Nearest function-like strict ancestor of the node at `path`. */
  owner(path: readonly number[]): readonly number[];
  /** Whether the node at `path` (the top of `stack`) is returned from its owner. */
  returned(path: readonly number[]): boolean;
  /** The owner name the walk recorded for the visited node, when it is an owner. */
  ownerName(): string | null;
}

const peelAt = (module: DeclNode, at: readonly number[]): readonly number[] => {
  let node = nodeAtPath(module, at);
  let current = at;
  while (node !== undefined && (AsExpr.is(node) || NonNull.is(node))) {
    // `as` and `!` both hold their operand in slot 0.
    current = [...current, AsExpr.slots.operand];
    node = AsExpr.is(node) ? AsExpr.operand(node) : NonNull.operand(node);
  }
  return current;
};

/** The callee spellings native facts read: `name` and `name.member`. */
const isCalleeShape = (node: DeclNode | undefined): boolean =>
  node !== undefined && (Ident.is(node) || (Member.is(node) && Ident.is(Member.object(node))));

/** Collects one module's local group c facts during its `walkBindingsV1` pass. */
export class NativeCallCollectorV1 {
  readonly #calls: LocalCallV1[] = [];
  readonly #actionMembers: LocalActionMemberV1[] = [];
  readonly #serverFunctions: LocalServerFunctionV1[] = [];

  constructor(
    private readonly module: DeclNode,
    private readonly context: CallWalkContextV1,
  ) {}

  visit(node: DeclNode, path: readonly number[], chain: ScopeChainV1): void {
    if (Call.is(node)) this.#call(node, path, chain);
    else if (OptionalChain.is(node)) this.#optionalChain(node, path, chain);
    else if (Member.is(node)) this.#member(node, path, chain);
    this.#serverFunction(node, path);
  }

  finish(): NativeModuleCallFactsV1 {
    return Object.freeze({
      calls: Object.freeze(this.#calls),
      actionMembers: Object.freeze(this.#actionMembers),
      serverFunctions: Object.freeze(this.#serverFunctions),
    });
  }

  #call(
    node: DeclNode & { readonly kind: "Call" },
    path: readonly number[],
    chain: ScopeChainV1,
  ): void {
    const calleeAt = peelAt(this.module, [...path, Call.slots.callee]);
    this.#calls.push(
      Object.freeze({
        occurrence: Object.freeze([...path]),
        owner: this.context.owner(path),
        returned: this.context.returned(path),
        declaration: this.#declarationValue(path),
        callee: isCalleeShape(nodeAtPath(this.module, calleeAt))
          ? Object.freeze({ occurrence: calleeAt })
          : undefined,
        args: Object.freeze(
          Call.args(node).map((_, index) => Object.freeze([...path, Call.argSlot(node, index)])),
        ),
        chain,
      }),
    );
    const callee = Call.callee(node);
    if (Member.is(callee) && ACTION_MEMBERS.has(Member.name(callee))) {
      this.#actionMembers.push(
        Object.freeze({
          occurrence: Object.freeze([...path]),
          member: Member.name(callee) as NativeActionMemberNameV1,
          object: Object.freeze([...path, Call.slots.callee, Member.slots.object]),
          chain,
        }),
      );
    }
  }

  /**
   * Each `ChainCall` of `base?.a(...)`-style chains. Its callee is the base (first segment) or the
   * base's member (second segment after a `ChainMember`); deeper prefixes have no spelling facts
   * read. Only the last segment is the whole chain's value.
   */
  #optionalChain(
    node: DeclNode & { readonly kind: "OptionalChain" },
    path: readonly number[],
    chain: ScopeChainV1,
  ): void {
    const segments = OptionalChain.segments(node);
    const baseAt = peelAt(this.module, [...path, OptionalChain.slots.base]);
    const base = nodeAtPath(this.module, baseAt);
    segments.forEach((segment, index) => {
      if (!ChainCall.is(segment)) return;
      const last = index === segments.length - 1;
      const segmentAt = [...path, 1 + index];
      let callee: LocalCalleeV1 | undefined;
      if (index === 0 && isCalleeShape(base)) callee = { occurrence: baseAt };
      else if (
        index === 1 &&
        base !== undefined &&
        Ident.is(base) &&
        ChainMember.is(segments[0]!)
      ) {
        callee = { occurrence: baseAt, member: ChainMember.name(segments[0]!) };
      }
      this.#calls.push(
        Object.freeze({
          occurrence: Object.freeze(last ? [...path] : segmentAt),
          owner: this.context.owner(path),
          returned: last && this.context.returned(path),
          declaration: last && this.#declarationValue(path),
          callee: callee === undefined ? undefined : Object.freeze(callee),
          args: Object.freeze(
            ChainCall.args(segment).map((_, arg) =>
              Object.freeze([...segmentAt, ChainCall.argSlot(segment, arg)]),
            ),
          ),
          chain,
        }),
      );
    });
    // Action members of the chain, outermost first as for nested calls. A prefix ending at segment
    // `index` is the chain itself when `index` is the last segment, else that segment's occurrence;
    // a called member is recorded at its call, an uncalled one at itself.
    const prefixAt = (index: number): readonly number[] =>
      Object.freeze(
        index < 0
          ? [...path, OptionalChain.slots.base]
          : index === segments.length - 1
            ? [...path]
            : [...path, 1 + index],
      );
    for (let index = segments.length - 1; index >= 0; index -= 1) {
      const segment = segments[index]!;
      if (!ChainMember.is(segment) || !ACTION_MEMBERS.has(ChainMember.name(segment))) continue;
      const called = index + 1 < segments.length && ChainCall.is(segments[index + 1]!);
      this.#actionMembers.push(
        Object.freeze({
          occurrence: prefixAt(called ? index + 1 : index),
          member: ChainMember.name(segment) as NativeActionMemberNameV1,
          object: prefixAt(index - 1),
          chain,
        }),
      );
    }
  }

  /** An uncalled action member (a called one is recorded with its call). */
  #member(
    node: DeclNode & { readonly kind: "Member" },
    path: readonly number[],
    chain: ScopeChainV1,
  ): void {
    if (!ACTION_MEMBERS.has(Member.name(node))) return;
    const parent = this.context.stack.at(-2);
    if (parent !== undefined && Call.is(parent) && path.at(-1) === Call.slots.callee) return;
    this.#actionMembers.push(
      Object.freeze({
        occurrence: Object.freeze([...path]),
        member: Member.name(node) as NativeActionMemberNameV1,
        object: Object.freeze([...path, Member.slots.object]),
        chain,
      }),
    );
  }

  #serverFunction(node: DeclNode, path: readonly number[]): void {
    const push = (form: "named" | "inline", name: string | null): void => {
      this.#serverFunctions.push(
        Object.freeze({ occurrence: Object.freeze([...path]), form, name }),
      );
    };
    if (FuncDecl.is(node) && FuncDecl.serverTier(node))
      push(path.length === 1 ? "named" : "inline", FuncDecl.name(node));
    else if (InlineServerCallableDecl.is(node))
      push(path.length === 1 ? "named" : "inline", InlineServerCallableDecl.name(node));
    else if (InlineServerFunction.is(node)) {
      // A `server-export` const's whole value is that declaration's server function, not another.
      if (!this.#serverExportValue(path)) push("inline", this.context.ownerName());
    } else if (VarDecl.is(node) && VarDecl.serverExport(node) && VarDecl.init(node) !== undefined) {
      const target = VarDecl.target(node);
      if (Ident.is(target)) push("named", Ident.name(target));
    }
  }

  /** The `VarDecl` whose whole initializer (through `as`/`!`) the top of the stack is, with its depth. */
  #initializerOf(
    path: readonly number[],
  ): { readonly declaration: DeclNode; readonly slot: number } | undefined {
    const stack = this.context.stack;
    let index = stack.length - 1;
    while (index > 0 && (AsExpr.is(stack[index - 1]!) || NonNull.is(stack[index - 1]!))) index -= 1;
    return index === 0 ? undefined : { declaration: stack[index - 1]!, slot: path[index]! };
  }

  /** The call is a declaration's whole initializer: a `VarDecl`'s, or a Router or core action declaration's call. */
  #declarationValue(path: readonly number[]): boolean {
    const parent = this.#initializerOf(path);
    if (parent === undefined) return false;
    const { declaration, slot } = parent;
    return (
      (VarDecl.is(declaration) && slot === VarDecl.slots.init) ||
      ((RouterDeclaration.is(declaration) || CoreActionDecl.is(declaration)) &&
        slot === RouterDeclaration.slots.call)
    );
  }

  #serverExportValue(path: readonly number[]): boolean {
    const parent = this.#initializerOf(path);
    return (
      parent !== undefined &&
      VarDecl.is(parent.declaration) &&
      VarDecl.serverExport(parent.declaration) &&
      parent.slot === VarDecl.slots.init
    );
  }
}

/**
 * A direct declaration reference: an import, a
 * function or component declaration (a `FunctionExpr` self-name included), or a `const` arrow.
 * NF lifts Router and core action `const`s into declaration kinds; they stay `const` values.
 */
function isDirectReference(module: DeclNode, binding: BindingV1 | undefined): boolean {
  if (binding === undefined) return false;
  if (binding.kind === "import") return true;
  const binder = bindingPathV1(binding);
  if (binding.kind === "function") {
    const declaration = nodeAtPath(module, binder);
    return (
      declaration !== undefined &&
      (FuncDecl.is(declaration) ||
        InlineServerCallableDecl.is(declaration) ||
        ComponentDecl.is(declaration) ||
        FunctionExpr.is(declaration))
    );
  }
  if (binding.kind !== "const" || binder.at(-1) !== VarDecl.slots.target) return false;
  const declarationAt = binder.slice(0, -1);
  const declaration = nodeAtPath(module, declarationAt);
  if (
    declaration === undefined ||
    !VarDecl.is(declaration) ||
    VarDecl.init(declaration) === undefined
  )
    return false;
  const value = nodeAtPath(module, peelAt(module, [...declarationAt, VarDecl.slots.init]));
  return value !== undefined && (Arrow.is(value) || InlineServerFunction.is(value));
}

const isInlineFunction = (node: DeclNode | undefined): boolean =>
  node !== undefined && (Arrow.is(node) || FunctionExpr.is(node) || InlineServerFunction.is(node));

// ---------------------------------------------------------------------------------------------
// View layer

/** What resolution reads from the view. */
export interface CallResolutionContextV1 {
  readonly project: ResolutionProjectV1;
  readonly cache: ResolutionCacheV1;
  /** A resolved value as a declaration target. */
  target(value: ResolvedValueV1): NativeTargetV1;
  /** The declaration target naming the node at `occurrence` of `path`. */
  targetAt(path: string, occurrence: readonly number[]): NativeTargetV1;
}

/** A use that roots a named server function: a server-callable argument (stage 0) or a client direct call (stage 1). */
interface RootUseV1 {
  readonly bucket: "invocation" | "query";
  readonly stage: 0 | 1;
  readonly target: { readonly path: string; readonly occurrence: readonly number[] };
  readonly use: readonly number[];
}

/** Group c facts of one module, resolved over the current project. */
export interface ResolvedCallFactsV1 {
  readonly calls: readonly NativeCallV1[];
  readonly argumentSites: readonly NativeArgumentSiteV1[];
  readonly actionMembers: readonly NativeActionMemberV1[];
  readonly rootUses: readonly RootUseV1[];
  /** `${path}\0${occurrence}` of every node a Router `query` or `action` call names as its source. */
  readonly used: readonly string[];
  readonly reads: ReadonlySet<string>;
}

const serverFunctionKey = (path: string, occurrence: readonly number[]): string =>
  `${path}\0${occurrence.join(".")}`;

/** Resolve module `path`'s local group c facts over the project. */
export function resolveNativeCallFactsV1(
  path: string,
  module: DeclNode,
  local: NativeModuleCallFactsV1,
  context: CallResolutionContextV1,
): ResolvedCallFactsV1 {
  const reads = new Set<string>();
  // The reads of the call being resolved (`recordNativeFactReadsV1`), from its callee to its last
  // argument site; flushed when the next call starts and after the last.
  let tracking = false;
  let callRow: NativeCallV1 | undefined;
  let callReads: Set<string> | undefined;
  const flushCallReads = (): void => {
    if (callRow !== undefined && callReads !== undefined) {
      recordNativeFactReadsV1(callRow, callReads);
    }
    callRow = undefined;
    callReads = undefined;
  };
  const valueIn = (
    at: string,
    occurrence: readonly number[],
    chain?: ScopeChainV1,
  ): ResolvedValueV1 => {
    const resolution = resolveValueV1(context.project, at, occurrence, {
      ...(chain === undefined ? {} : { chain }),
      cache: context.cache,
    });
    for (const read of resolution.reads) reads.add(read);
    if (at !== path) reads.add(at);
    if (tracking) {
      for (const read of resolution.reads) if (read !== path) (callReads ??= new Set()).add(read);
      if (at !== path) (callReads ??= new Set()).add(at);
    }
    return resolution.value;
  };
  const value = (occurrence: readonly number[], chain: ScopeChainV1): ResolvedValueV1 =>
    valueIn(path, occurrence, chain);
  const node = (occurrence: readonly number[]): DeclNode | undefined =>
    nodeAtPath(module, occurrence);
  const serverModule = Module.is(module) && Module.serverDirective(module);

  const calls: NativeCallV1[] = [];
  const argumentSites: NativeArgumentSiteV1[] = [];
  const rootUses: RootUseV1[] = [];
  const used: string[] = [];
  const markUsed = (resolved: ResolvedValueV1): void => {
    if (resolved.kind === "node") used.push(serverFunctionKey(resolved.path, resolved.occurrence));
  };

  for (const call of local.calls) {
    flushCallReads();
    tracking = true;
    let callee: ResolvedValueV1 | undefined;
    if (call.callee !== undefined) {
      callee = value(call.callee.occurrence, call.chain);
      if (call.callee.member !== undefined) {
        callee =
          callee.kind === "package-namespace"
            ? {
                kind: "package-export",
                package: callee.package,
                export: call.callee.member,
                origin: callee.origin,
              }
            : { kind: "unresolved" };
      }
    }
    const native = callee === undefined ? undefined : classifyCall(callee);
    let edge: NativeCallEdgeV1 | null = null;
    if (callee?.kind === "node") {
      const declaration = callee.node;
      const kind = RouterQueryDeclaration.is(declaration)
        ? "query-read"
        : RouterActionDeclaration.is(declaration) &&
            RouterActionDeclaration.optimismMode(declaration) === undefined
          ? "action-call"
          : call.callee!.member === undefined &&
              isDirectReference(module, calleeBinding(module, call))
            ? "direct-call"
            : undefined;
      if (kind !== undefined) edge = Object.freeze({ kind, target: context.target(callee) });
    }
    if (native === undefined && edge === null) continue;
    const queryKey =
      native?.export === "query" && native.package === ROUTER ? queryKeyOf(call) : undefined;
    callRow = Object.freeze({
      occurrence: call.occurrence,
      owner: call.owner,
      returned: call.returned,
      native:
        native === undefined
          ? null
          : (Object.freeze({
              ...native,
              declaration: call.declaration,
              ...(queryKey === undefined ? {} : { queryKey }),
            }) as NativeCallClassV1),
      edge,
    });
    calls.push(callRow);

    const site = (index: number, role: NativeArgumentRoleV1, target: NativeTargetV1): void => {
      argumentSites.push(
        Object.freeze({
          call: call.occurrence,
          index,
          occurrence: call.args[index]!,
          role,
          target,
        }),
      );
    };
    if (edge?.kind === "query-read")
      call.args.forEach((_, index) => site(index, "query-argument", edge.target));
    if (edge?.kind === "direct-call" && callee?.kind === "node" && !serverModule) {
      const owner = node(call.owner);
      if (owner === undefined || call.owner.length === 0 || !isServerFunctionNodeV1(owner)) {
        rootUses.push({ bucket: "invocation", stage: 1, target: callee, use: call.occurrence });
      }
    }
    if (native === undefined || native.package !== ROUTER || call.args.length === 0) continue;
    const sourceAt = peelAt(module, call.args[0]!);
    const source = node(sourceAt);
    if (source === undefined || source.kind === "Spread") continue;
    if (native.export === "useAction" || native.export === "useSubmissions") {
      if (!isCalleeShape(source)) continue;
      const action = value(sourceAt, call.chain);
      if (
        action.kind === "node" &&
        RouterActionDeclaration.is(action.node) &&
        RouterActionDeclaration.optimismMode(action.node) === undefined
      ) {
        site(0, "action", context.target(action));
      }
      continue;
    }
    if (native.export !== "query" && native.export !== "action") continue;
    const bucket = native.export === "query" ? "query" : "invocation";
    if (native.export === "query") {
      // `GET(fn)` inline or behind a `const` / import (a `server-export` const is itself the server value).
      const wrapper = Call.is(source)
        ? { kind: "node" as const, path, node: source, occurrence: sourceAt }
        : isCalleeShape(source)
          ? value(sourceAt, call.chain)
          : undefined;
      const get =
        wrapper === undefined
          ? undefined
          : explicitGetCallV1(wrapper, (at, occurrence) => valueIn(at, occurrence));
      const server = get === undefined ? undefined : getArgumentValue(get.call.path, get.argument);
      if (server !== undefined) {
        site(0, "server-callable", context.target(server));
        markUsed(server);
        rootUses.push({ bucket, stage: 0, target: server, use: call.args[0]! });
        continue;
      }
    }
    if (isInlineFunction(source)) {
      const self = { kind: "node" as const, path, node: source, occurrence: sourceAt };
      site(0, "server-callable", context.target(self));
      markUsed(self);
      rootUses.push({ bucket, stage: 0, target: self, use: call.args[0]! });
    } else if (Ident.is(source)) {
      const resolved = value(sourceAt, call.chain);
      markUsed(resolved);
      // A Router action source's `const` alias of a server value is that value, as classification
      // reads it: the action source binds the server function in client code, so the alias is bound.
      // A query source binds only its query projection, so a local alias is no query source (KST_ROUTER_QUERY_SOURCE_INVALID).
      if (
        resolved.kind === "node" &&
        (isDirectReference(module, call.chain.lookup(Ident.name(source))) ||
          (bucket === "invocation" && isServerValueV1(resolved)))
      ) {
        site(0, "server-callable", context.target(resolved));
        rootUses.push({ bucket, stage: 0, target: resolved, use: call.args[0]! });
      }
    }
  }

  /** `GET`'s argument: a name or namespace member resolving to a node, or an inline function. */
  function getArgumentValue(
    at: string,
    occurrence: readonly number[],
  ): Extract<ResolvedValueV1, { kind: "node" }> | undefined {
    const owner = context.project.moduleAt(at);
    if (owner === undefined) return undefined;
    const argumentAt = peelAt(owner, occurrence);
    const argument = nodeAtPath(owner, argumentAt);
    if (isInlineFunction(argument))
      return { kind: "node", path: at, node: argument!, occurrence: argumentAt };
    if (!isCalleeShape(argument)) return undefined;
    const resolved = valueIn(at, argumentAt);
    return resolved.kind === "node" ? resolved : undefined;
  }

  /**
   * A query key: a string literal, or a name whose `const` value is one. `as` and `!` are looked
   * through at every step, and a name a `const` initializer names is followed in turn.
   */
  function queryKeyOf(call: LocalCallV1): NativeQueryKeyV1 {
    const keyAt = call.args[1];
    if (keyAt === undefined) return DYNAMIC;
    const at = peelAt(module, keyAt);
    const key = node(at);
    if (key !== undefined && StrLit.is(key))
      return Object.freeze({ kind: "literal", value: StrLit.value(key) });
    if (key === undefined || !Ident.is(key)) return DYNAMIC;
    const seen = new Set<string>();
    let resolved = value(at, call.chain);
    while (resolved.kind === "node" && seen.size < MAX_QUERY_KEY_HOPS) {
      const owner = context.project.moduleAt(resolved.path);
      if (owner === undefined) return DYNAMIC;
      let occurrence = resolved.occurrence;
      // A `server-export` const is the value resolution stops at; its initializer is the string.
      if (VarDecl.is(resolved.node) && VarDecl.serverExport(resolved.node)) {
        if (VarDecl.init(resolved.node) === undefined) return DYNAMIC;
        occurrence = [...occurrence, VarDecl.slots.init];
      }
      occurrence = peelAt(owner, occurrence);
      const constant = nodeAtPath(owner, occurrence);
      if (constant !== undefined && StrLit.is(constant)) {
        return Object.freeze({
          kind: "static-constant",
          value: StrLit.value(constant),
          constant: Ident.name(key),
        });
      }
      const id = `${resolved.path}\0${occurrence.join(".")}`;
      if (constant === undefined || !Ident.is(constant) || seen.has(id)) return DYNAMIC;
      seen.add(id);
      resolved = valueIn(resolved.path, occurrence);
    }
    return DYNAMIC;
  }

  flushCallReads();
  tracking = false;

  const actionMembers: NativeActionMemberV1[] = [];
  for (const member of local.actionMembers) {
    const target = actionTarget(member.object, member.chain);
    if (target !== undefined)
      actionMembers.push(
        Object.freeze({ occurrence: member.occurrence, member: member.member, target }),
      );
  }

  /** The Router action an action member reads: a declaration, an inline `action(...)` call, or through `.with(...)`. */
  function actionTarget(
    occurrence: readonly number[],
    chain: ScopeChainV1,
  ): NativeTargetV1 | undefined {
    const at = peelAt(module, occurrence);
    const object = node(at);
    if (object === undefined) return undefined;
    const parent = at.length === 0 ? undefined : node(at.slice(0, -1));
    if (parent !== undefined && OptionalChain.is(parent) && at.at(-1)! > OptionalChain.slots.base) {
      return chainActionTarget(at.slice(0, -1), parent, at.at(-1)! - 1, chain);
    }
    if (Call.is(object)) {
      const calleeAt = peelAt(module, [...at, Call.slots.callee]);
      if (isCalleeShape(node(calleeAt))) {
        const callee = value(calleeAt, chain);
        if (
          callee.kind === "package-export" &&
          callee.package === ROUTER &&
          callee.export === "action"
        ) {
          return context.targetAt(path, at);
        }
      }
      const inner = Call.callee(object);
      return Member.is(inner) && ACTION_MEMBERS.has(Member.name(inner))
        ? actionTarget([...at, Call.slots.callee, Member.slots.object], chain)
        : undefined;
    }
    if (!isCalleeShape(object)) return undefined;
    const action = value(at, chain);
    return action.kind === "node" &&
      RouterActionDeclaration.is(action.node) &&
      RouterActionDeclaration.optimismMode(action.node) === undefined
      ? context.target(action)
      : undefined;
  }

  /**
   * The Router action the chain prefix ending at segment `index` of the `OptionalChain` at
   * `chainAt` reads: a call to Router's `action` (named by the chain base or the base's member),
   * or an action member call whose object reads one.
   */
  function chainActionTarget(
    chainAt: readonly number[],
    optional: DeclNode & { readonly kind: "OptionalChain" },
    index: number,
    chain: ScopeChainV1,
  ): NativeTargetV1 | undefined {
    const segments = OptionalChain.segments(optional);
    if (!ChainCall.is(segments[index]!)) return undefined;
    const prefixAt = (end: number): readonly number[] =>
      end < 0 ? [...chainAt, OptionalChain.slots.base] : [...chainAt, 1 + end];
    const callee = index > 0 ? segments[index - 1]! : undefined;
    if (
      callee !== undefined &&
      ChainMember.is(callee) &&
      ACTION_MEMBERS.has(ChainMember.name(callee))
    ) {
      return actionTarget(prefixAt(index - 2), chain);
    }
    const baseAt = peelAt(module, [...chainAt, OptionalChain.slots.base]);
    const base = node(baseAt);
    let resolved: ResolvedValueV1 | undefined;
    if (index === 0 && isCalleeShape(base)) resolved = value(baseAt, chain);
    else if (
      index === 1 &&
      base !== undefined &&
      Ident.is(base) &&
      callee !== undefined &&
      ChainMember.is(callee)
    ) {
      const object = value(baseAt, chain);
      if (object.kind === "package-namespace")
        resolved = {
          kind: "package-export",
          package: object.package,
          export: ChainMember.name(callee),
          origin: object.origin,
        };
    }
    return resolved?.kind === "package-export" &&
      resolved.package === ROUTER &&
      resolved.export === "action"
      ? context.targetAt(path, prefixAt(index))
      : undefined;
  }

  return Object.freeze({
    calls: Object.freeze(calls),
    argumentSites: Object.freeze(argumentSites),
    actionMembers: Object.freeze(actionMembers),
    rootUses: Object.freeze(rootUses),
    used: Object.freeze(used),
    reads: Object.freeze(reads),
  });
}

const DYNAMIC: NativeQueryKeyV1 = Object.freeze({ kind: "dynamic" });
/** Casted-alias hops a query key follows before it is dynamic. */
const MAX_QUERY_KEY_HOPS = 64;

/** The binding a plain-name callee reads (none for a namespace member or chain member). */
function calleeBinding(module: DeclNode, call: LocalCallV1): BindingV1 | undefined {
  const callee = call.callee === undefined ? undefined : nodeAtPath(module, call.callee.occurrence);
  return callee !== undefined && Ident.is(callee)
    ? call.chain.lookup(Ident.name(callee))
    : undefined;
}

/** The native classification of a call whose callee resolved to `value`: Router and Solid exports. */
function classifyCall(
  value: ResolvedValueV1,
): Omit<NativeCallClassV1, "declaration" | "queryKey"> | undefined {
  if (value.kind !== "package-export") return undefined;
  if (value.package === SOLID) {
    if (UNMANAGED_SOLID_EXPORTS.has(value.export))
      return { kind: "unmanaged", package: SOLID, export: value.export };
    return value.export === "action"
      ? { kind: "native", package: SOLID, export: "action" }
      : undefined;
  }
  if (value.package === ROUTER_FS) {
    return ROUTER_FS_NATIVE_EXPORTS.has(value.export)
      ? { kind: "native", package: ROUTER_FS, export: value.export }
      : undefined;
  }
  if (value.package !== ROUTER) return undefined;
  if (value.export === "query") return { kind: "query", package: ROUTER, export: "query" };
  return ROUTER_NATIVE_EXPORTS.has(value.export)
    ? { kind: "native", package: ROUTER, export: value.export }
    : undefined;
}

/**
 * The project's server roots: each named server function (a top-level `"use server"` function or
 * a `server-export` const) a Router `query` source, a Router `action` source, or a direct call from
 * client code names, with its first use (sources before direct calls, then path and document
 * order). Reads every module's resolved facts once.
 */
export function nativeServerRootsV1(
  paths: readonly string[],
  resolved: (path: string) => ResolvedCallFactsV1,
  serverFunctions: (path: string) => readonly LocalServerFunctionV1[],
): NativeServerRootsV1 {
  const ordered = [...paths].sort(canonicalBytewiseCompare);
  const named = new Map<string, Map<string, string>>();
  const namedAt = (path: string, occurrence: readonly number[]): string | undefined => {
    let byOccurrence = named.get(path);
    if (byOccurrence === undefined) {
      byOccurrence = new Map(
        serverFunctions(path)
          .filter((row) => row.form === "named" && row.name !== null)
          .map((row) => [row.occurrence.join("."), row.name!]),
      );
      named.set(path, byOccurrence);
    }
    return byOccurrence.get(occurrence.join("."));
  };
  const buckets = {
    invocation: new Map<string, NativeServerRootV1>(),
    query: new Map<string, NativeServerRootV1>(),
  };
  const used = new Set<string>();
  for (const stage of [0, 1] as const) {
    for (const path of ordered) {
      const facts = resolved(path);
      if (stage === 0) for (const key of facts.used) used.add(key);
      for (const use of facts.rootUses) {
        if (use.stage !== stage) continue;
        const name = namedAt(use.target.path, use.target.occurrence);
        if (name === undefined) continue;
        const key = `${use.target.path}\0${name}`;
        const bucket = buckets[use.bucket];
        if (!bucket.has(key)) {
          bucket.set(
            key,
            Object.freeze({
              key: Object.freeze({ modulePath: use.target.path, localName: name }),
              use: Object.freeze({ path, occurrence: use.use }),
            }),
          );
        }
      }
    }
  }
  const order = (left: NativeServerRootV1, right: NativeServerRootV1): number =>
    canonicalBytewiseCompare(left.key.modulePath, right.key.modulePath) ||
    canonicalBytewiseCompare(left.key.localName, right.key.localName);
  return Object.freeze({
    invocation: Object.freeze([...buckets.invocation.values()].sort(order)),
    query: Object.freeze([...buckets.query.values()].sort(order)),
    usedByNativeCall: (path: string, occurrence: readonly number[]) =>
      used.has(serverFunctionKey(path, occurrence)),
  });
}

/** Server function rows of one module with `usedByNativeCall` from the project's roots. */
export function nativeServerFunctionsV1(
  path: string,
  local: NativeModuleCallFactsV1,
  roots: NativeServerRootsV1,
): readonly NativeServerFunctionV1[] {
  return Object.freeze(
    local.serverFunctions.map((row) =>
      Object.freeze({
        ...row,
        usedByNativeCall: roots.usedByNativeCall(path, row.occurrence),
      }),
    ),
  );
}
