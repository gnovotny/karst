/**
 * Execution tier is DECLARED, not inferred — not from a free `ctx`,
 * `action()` reach, or a view bind edge. `"use server"` lowers to a
 * `FuncDecl` carrying {@link SERVER_TIER_ATOM}; an unmarked module-scope
 * function is client. The marker is an atom so tier moves the content id.
 *
 * This module is the sole spelling. {@link moduleFunctionsByTier} enumerates;
 * {@link isServerTierFunction} is derived from it.
 */
import { Arrow, FuncDecl, FunctionExpr, Module, VarDecl } from "./generated/nodes.gen";
import { IrError, type NormNode } from "./node";
import type { AtomNodeOfFamily, NodeLike } from "./schema/node-family";

/** The `FuncDecl` second atom that says "this declaration runs on the server". */
export const SERVER_TIER_ATOM = "server";

/** The `VarDecl` second atom that marks one evaluated export of a server module. */
export const SERVER_MODULE_EXPORT_ATOM = "server-export";

/**
 * The `Module` atom that records an authored module `"use server"` directive. It keeps
 * placement: a module directive and per-function directives on every exported function are
 * different authored forms and different NF. Under it every exported top-level `VarDecl` carries
 * {@link SERVER_MODULE_EXPORT_ATOM} and every exported `FuncDecl` {@link SERVER_TIER_ATOM}
 * (`validateNode`).
 */
export const SERVER_MODULE_DIRECTIVE_ATOM = "server-module";

/**
 * The `FuncDecl` atoms that record a top-level `const f = GET(<"use server" function>)` definition
 * (`GET` from `@solidjs/web/server-functions`): the server function prints back inside the `GET`
 * call, as an arrow or as a function expression named `f`. The node is the named server function
 * `export async function f() { "use server"; ... }` lowers to, plus the marker.
 */
export const GET_ARROW_ATOM = "get-arrow";
export const GET_FUNCTION_ATOM = "get-function";

/** The package whose `GET` a `get`-marked `FuncDecl` prints its definition through. */
export const SERVER_FUNCTIONS_PACKAGE = "@solidjs/web/server-functions";

/** Is this node a server function defined as `const f = GET(...)` (its `get` atom)? */
export function isGetServerFunction(node: NodeLike): boolean {
  return FuncDecl.is(node) && FuncDecl.get(node) !== undefined;
}

export type Tier = "client" | "server";

/**
 * The tier a module-scope `FuncDecl` declares.
 *
 * ATOM-ONLY, and deliberately not placement-aware: a node that is not a
 * `FuncDecl` at all gets `null`, so "not a function declaration" is never
 * confused with "client" — the `undefined`-means-unchecked hole this leg has
 * already paid for twice — but a `FuncDecl` NESTED in a component body or a
 * block answers `"client"` rather than `null`. That is what its callers want
 * (a nested function IS client, by position), and `validateNode` is what
 * guarantees the marker cannot appear there. Use {@link moduleFunctionsByTier}
 * when the question is specifically about module scope.
 *
 * Structurally typed on purpose. `DeclIndex`'s `DeclNode` carries `kind: string`
 * rather than `NormKind`, and a predicate that only accepted `NormNode` would
 * have been unavailable at exactly the seam that needed it — the bind-target
 * chokepoint — which is how a tier question ends up answered in two places
 * instead of one.
 */
export function functionTier(node: NodeLike): Tier | null {
  if (!FuncDecl.is(node)) return null;
  return FuncDecl.serverTier(node) ? "server" : "client";
}

/**
 * Partition a `Module` NF's direct function declarations by declared tier.
 *
 * Direct children only: a `FuncDecl` nested in a component body or a block is
 * client by position and never carries the marker (graph refuses it there), so
 * including it here would answer a question nobody asked.
 */
export function moduleFunctionsByTier(module: NormNode): {
  readonly server: readonly NormNode[];
  readonly client: readonly NormNode[];
} {
  const server: NormNode[] = [];
  const client: NormNode[] = [];
  if (!Module.is(module))
    throw new IrError(
      "KST_MALFORMED_WIRE_INPUT",
      `moduleFunctionsByTier expects a Module, not ${module.kind}`,
    );
  for (const child of Module.statements(module)) {
    const tier = functionTier(child);
    if (tier === "server") server.push(child);
    else if (tier === "client") client.push(child);
  }
  return { server: Object.freeze(server), client: Object.freeze(client) };
}

/** Does this node declare the server tier? Derived from {@link functionTier}. */
export function isServerTierFunction(node: NodeLike): boolean {
  return functionTier(node) === "server";
}

/** Does this module carry the module `"use server"` directive? */
export function isServerModule(node: NodeLike): boolean {
  return Module.is(node) && Module.serverDirective(node);
}

/** Does this declaration preserve an evaluated export selected by a module directive? */
export function isServerModuleExport(node: NodeLike): boolean {
  return VarDecl.is(node) && VarDecl.serverExport(node);
}

/** Direct callable syntax retained by one evaluated server-module export. */
export function serverModuleExportCallable<F extends AtomNodeOfFamily<F>>(
  node: AtomNodeOfFamily<F>,
): F | undefined {
  if (!VarDecl.is(node) || !VarDecl.serverExport(node)) return undefined;
  const initializer = VarDecl.init(node);
  return initializer !== undefined && (Arrow.is(initializer) || FunctionExpr.is(initializer))
    ? initializer
    : undefined;
}

/** Does this node declare the client tier — an unmarked module-scope function? */
export function isClientTierFunction(node: NodeLike): boolean {
  return functionTier(node) === "client";
}
