import type { DeclNode } from "./decl-index";
import {
  Call,
  CoreActionDecl,
  FuncDecl,
  InlineServerCallableDecl,
  NumLit,
  ObjectLit,
  Prop,
  RouterActionDeclaration,
  RouterQueryDeclaration,
} from "./generated/nodes.gen";

export const CORE_ACTION_DECL_KIND = "CoreActionDecl" as const;
export const ROUTER_ACTION_DECL_KINDS = Object.freeze([
  "RouterClientActionDecl",
  "RouterServerActionDecl",
] as const);
export const ACTION_DECL_KINDS = Object.freeze([
  CORE_ACTION_DECL_KIND,
  ...ROUTER_ACTION_DECL_KINDS,
] as const);
export const QUERY_DECL_KINDS = Object.freeze([
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
] as const);

export type CoreActionDeclKind = typeof CORE_ACTION_DECL_KIND;
export type RouterActionDeclKind = (typeof ROUTER_ACTION_DECL_KINDS)[number];
export type ActionDeclKind = (typeof ACTION_DECL_KINDS)[number];
export type QueryDeclKind = (typeof QUERY_DECL_KINDS)[number];

export type NativeDataCall = DeclNode & { readonly kind: "Call" };
/** `CoreActionDecl`: the name and the call. */
export type ExactNativeDataDeclaration<Kind extends string> = DeclNode & {
  readonly kind: Kind;
  readonly atoms: readonly [string];
  readonly children: readonly [NativeDataCall];
};
/** A router declaration without a mode: the name, the call and `Missing` options. */
export type ExactNativeRouterDeclaration<Kind extends string> = DeclNode & {
  readonly kind: Kind;
  readonly atoms: readonly [string];
  readonly children: readonly [NativeDataCall, DeclNode];
};
/** Router query: the options child is `Missing` unless the live-refresh mode is present. */
type ExactNativeQueryDeclaration<Kind extends string> = DeclNode & {
  readonly kind: Kind;
  readonly atoms: readonly [string] | readonly [string, "live-refresh", string];
  readonly children: readonly [NativeDataCall, DeclNode];
};
type ExactNativeOptimisticActionDeclaration = DeclNode & {
  readonly kind: "RouterClientActionDecl" | "RouterServerActionDecl";
  readonly atoms: readonly [string, "optimism", string];
  readonly children: readonly [NativeDataCall, DeclNode];
};

export type CoreActionDecl = ExactNativeDataDeclaration<CoreActionDeclKind>;
export type RouterClientActionDecl =
  | ExactNativeRouterDeclaration<"RouterClientActionDecl">
  | (ExactNativeOptimisticActionDeclaration & { readonly kind: "RouterClientActionDecl" });
export type RouterServerActionDecl =
  | ExactNativeRouterDeclaration<"RouterServerActionDecl">
  | (ExactNativeOptimisticActionDeclaration & { readonly kind: "RouterServerActionDecl" });
export type RouterActionDecl = RouterClientActionDecl | RouterServerActionDecl;
export type ActionDecl = CoreActionDecl | RouterActionDecl;
export type RouterClientQueryDecl = ExactNativeQueryDeclaration<"RouterClientQueryDecl">;
export type RouterServerQueryDecl = ExactNativeQueryDeclaration<"RouterServerQueryDecl">;
export type QueryDecl = RouterClientQueryDecl | RouterServerQueryDecl;

export const CALLABLE_ROOT_DECL_KINDS = Object.freeze([
  "FuncDecl",
  "InlineServerCallableDecl",
  ...ACTION_DECL_KINDS,
  ...QUERY_DECL_KINDS,
] as const);
export type CallableRootDeclKind = (typeof CALLABLE_ROOT_DECL_KINDS)[number];
export type CallableRootDecl =
  | (DeclNode & { readonly kind: "FuncDecl" | "InlineServerCallableDecl" })
  | ActionDecl
  | QueryDecl;

const ACTION_DECL_KIND_SET: ReadonlySet<string> = new Set(ACTION_DECL_KINDS);
const QUERY_DECL_KIND_SET: ReadonlySet<string> = new Set(QUERY_DECL_KINDS);
const CALLABLE_ROOT_DECL_KIND_SET: ReadonlySet<string> = new Set(CALLABLE_ROOT_DECL_KINDS);

/** A declaration's call, when it is an ordinary `Call`. */
function isNativeDataCall(call: DeclNode | undefined): call is NativeDataCall {
  return call !== undefined && Call.is(call);
}

/** Name and call only: no mode atoms and no options. */
function hasExactCallDeclarationShape(node: DeclNode): boolean {
  if (CoreActionDecl.is(node)) return isNativeDataCall(CoreActionDecl.call(node));
  return (
    RouterActionDeclaration.is(node) &&
    RouterActionDeclaration.optimismMode(node) === undefined &&
    RouterActionDeclaration.options(node) === undefined &&
    isNativeDataCall(RouterActionDeclaration.call(node))
  );
}

function hasExactActionDeclarationShape(node: DeclNode): boolean {
  if (hasExactCallDeclarationShape(node)) return true;
  if (!RouterActionDeclaration.is(node)) return false;
  const handle = RouterActionDeclaration.optimismHandle(node);
  const options = RouterActionDeclaration.options(node);
  return (
    handle !== undefined &&
    handle !== "" &&
    isNativeDataCall(RouterActionDeclaration.call(node)) &&
    options !== undefined &&
    ObjectLit.is(options)
  );
}

function hasInertLiveRefreshOptions(node: DeclNode): boolean {
  if (!ObjectLit.is(node) || ObjectLit.propertyCount(node) > 1) return false;
  if (ObjectLit.propertyCount(node) === 0) return true;
  const property = ObjectLit.property(node, 0);
  // An object method is never the inert poll interval.
  if (!Prop.is(property) || Prop.key(property) !== "pollIntervalMs") return false;
  const value: DeclNode = Prop.value(property);
  return (
    NumLit.is(value) &&
    Number.isFinite(Number(NumLit.value(value))) &&
    Number(NumLit.value(value)) > 0
  );
}

function hasExactQueryDeclarationShape(node: DeclNode): boolean {
  if (!RouterQueryDeclaration.is(node)) return false;
  const handle = RouterQueryDeclaration.liveRefreshHandle(node);
  const live = handle !== undefined && handle !== "";
  const options = RouterQueryDeclaration.options(node);
  return (
    (RouterQueryDeclaration.liveRefreshMode(node) === undefined || live) &&
    isNativeDataCall(RouterQueryDeclaration.call(node)) &&
    (options === undefined || (live && hasInertLiveRefreshOptions(options)))
  );
}

export function isActionDecl(node: DeclNode): node is ActionDecl {
  return ACTION_DECL_KIND_SET.has(node.kind) && hasExactActionDeclarationShape(node);
}

export function isQueryDecl(node: DeclNode): node is QueryDecl {
  return QUERY_DECL_KIND_SET.has(node.kind) && hasExactQueryDeclarationShape(node);
}

export function isCallableRootDecl(node: DeclNode): node is CallableRootDecl {
  if (!CALLABLE_ROOT_DECL_KIND_SET.has(node.kind)) return false;
  if (FuncDecl.is(node) || InlineServerCallableDecl.is(node)) return true;
  return isActionDecl(node) || isQueryDecl(node);
}

export interface NativeDataDeclarationParts {
  readonly name: string;
  readonly call: NativeDataCall;
  readonly liveRefreshLocal?: string;
  readonly liveRefreshOptions?: DeclNode;
  readonly optimismLocal?: string;
  readonly optimismOptions?: DeclNode;
}

/** Structural projection over an already validated exact-call native leaf. */
export function nativeDataDeclarationParts(node: DeclNode): NativeDataDeclarationParts | null {
  if (CoreActionDecl.is(node)) {
    const name: string | undefined = CoreActionDecl.name(node);
    const call = CoreActionDecl.call(node);
    if (name === undefined || !hasExactActionDeclarationShape(node) || !isNativeDataCall(call))
      return null;
    return Object.freeze({ name, call });
  }
  if (RouterActionDeclaration.is(node)) {
    const name: string | undefined = RouterActionDeclaration.name(node);
    const call = RouterActionDeclaration.call(node);
    if (name === undefined || !hasExactActionDeclarationShape(node) || !isNativeDataCall(call))
      return null;
    const optimismLocal = RouterActionDeclaration.optimismHandle(node);
    const optimismOptions = RouterActionDeclaration.options(node);
    return Object.freeze({
      name,
      call,
      ...(optimismLocal === undefined ? {} : { optimismLocal }),
      ...(optimismOptions === undefined ? {} : { optimismOptions }),
    });
  }
  if (RouterQueryDeclaration.is(node)) {
    const name: string | undefined = RouterQueryDeclaration.name(node);
    const call = RouterQueryDeclaration.call(node);
    if (name === undefined || !hasExactQueryDeclarationShape(node) || !isNativeDataCall(call))
      return null;
    const liveRefreshLocal = RouterQueryDeclaration.liveRefreshHandle(node);
    const liveRefreshOptions = RouterQueryDeclaration.options(node);
    return Object.freeze({
      name,
      call,
      ...(liveRefreshLocal === undefined ? {} : { liveRefreshLocal }),
      ...(liveRefreshOptions === undefined ? {} : { liveRefreshOptions }),
    });
  }
  return null;
}
