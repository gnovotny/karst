/** Server function values and nodes, and `GET(...)` of `@solidjs/web/server-functions`. */
import type { DeclNode, ResolvedValueV1 } from "@karst/nf-core";
import {
  Call,
  FuncDecl,
  InlineServerCallableDecl,
  InlineServerFunction,
  VarDecl,
} from "@karst/nf-core/nodes";
import type { ExplicitGetV1 } from "./native-data-classification";

export const SERVER_FUNCTIONS = "@solidjs/web/server-functions";

/** A server function value: a classification argument that makes a Router declaration server. */
export function isServerValueV1(value: ResolvedValueV1): boolean {
  if (value.kind !== "node") return false;
  const node = value.node;
  return (
    (FuncDecl.is(node) && FuncDecl.serverTier(node)) ||
    InlineServerCallableDecl.is(node) ||
    InlineServerFunction.is(node) ||
    (VarDecl.is(node) && VarDecl.serverExport(node))
  );
}

/** A server function node: an inline server function or callable, or a `"use server"` `FuncDecl`. */
export function isServerFunctionNodeV1(node: DeclNode): boolean {
  return (
    InlineServerFunction.is(node) ||
    InlineServerCallableDecl.is(node) ||
    (FuncDecl.is(node) && FuncDecl.serverTier(node))
  );
}

/**
 * `GET(<argument>)` from `@solidjs/web/server-functions`: `value` is a one-argument `Call` whose
 * callee `resolve` reaches that export. Returns the call and its argument's occurrence; whether
 * the argument is a server value is the caller's rule. Shared by classification and the native
 * facts deriver (`native-facts-calls.ts`).
 */
export function explicitGetCallV1(
  value: ResolvedValueV1,
  resolve: (path: string, occurrence: readonly number[]) => ResolvedValueV1,
): { readonly call: ExplicitGetV1; readonly argument: readonly number[] } | undefined {
  if (value.kind !== "node" || !Call.is(value.node) || Call.argCount(value.node) !== 1)
    return undefined;
  const callee = resolve(value.path, [...value.occurrence, Call.slots.callee]);
  if (
    callee.kind !== "package-export" ||
    callee.package !== SERVER_FUNCTIONS ||
    callee.export !== "GET"
  )
    return undefined;
  return {
    call: Object.freeze({ path: value.path, occurrence: value.occurrence, origin: callee.origin }),
    argument: [...value.occurrence, Call.argSlot(value.node, 0)],
  };
}
