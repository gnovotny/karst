/**
 * `wrapFnAsModule` — the executor wrapper. One wrapper,
 * two hosts: the client store and the server predicate/handler lanes all
 * run a committed `fn` through THIS wrapper, so the differential family sees one
 * convention. Shared by server and client — one implementation.
 */
import { FuncDecl, Ident, VarDecl } from "./generated/nodes.gen";
import { declaredFunction } from "./marker";
import type { NormNode } from "./node";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";

/**
 * A deterministic, format-valid content id for a `wrapFnAsModule` WRAPPER node.
 *
 * The wrapper is an EXECUTION-ONLY shell: it is never hashed, encoded,
 * checkpointed, or put on the wire — the interpreter walks it by `kind`/`atoms`/
 * `children` and never reads `id`. The COMMITTED artifact (the `FuncDecl` child)
 * keeps its authentic blake3 merkle id, so the one-normalization invariant on
 * committed IR is untouched. The wrapper nodes still need SOME `id`
 * to satisfy the `NormNode` shape; we derive it deterministically (a
 * metering determinism obligation — stable run-to-run) from a structural seed so each
 * wrapper node is distinct. This is a placeholder for an ephemeral scaffold, NOT
 * a blake3 hash — nothing in the pipeline treats a wrapper id as identity.
 */
function synthId(seed: string): string {
  let h = 0x811c9dc5; // FNV-1a offset basis
  let hex = "";
  for (let round = 0; hex.length < CANONICAL_DIGEST_HEX_LENGTH; round++) {
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i) + round;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    hex += (h >>> 0).toString(16).padStart(8, "0");
  }
  return `b3:${hex.slice(0, CANONICAL_DIGEST_HEX_LENGTH)}`;
}

/**
 * Wrap a committed function declaration — a `FuncDecl`, or a `const` binding an arrow or function
 * expression ({@link declaredFunction}) — into a runnable `Module` whose trailing
 * value is the function CLOSURE (— projection execution). The project service
 * commits a `fn` as a bare `FuncDecl`, but the store runs a node body through
 * `interp.run`, which requires a `Module` whose final expression evaluates to
 * the node closure (`KST_INTERPRETER_EVALUATION_INVALID: run() expects a Module, got FuncDecl` otherwise).
 * The wrapper is exactly:
 *
 *     Module [ <funcDecl>, ExprStmt(Ident(<name>)) ]
 *
 * `execBody` hoists the `FuncDecl` (declaring the closure under its name) or runs the `const`,
 * then the trailing `ExprStmt` references it by name, so `run()` yields the Closure.
 *
 * CALLING CONVENTION (no legacy ambient `ctx`): a committed fn
 * receives exactly its authored arguments; `ctx` is NOT a parameter but the
 * imported capability bindings the invoker endows. The store compiles this module
 * with the declared bind handles as capabilities and invokes
 * `callClosure(closure, authoredArgs, { capabilities: { ...handles } })`.
 * A free name absent from that per-call roster stays unbound (KST_UNBOUND_IDENTIFIER_AT_RUNTIME); a local or
 * authored parameter with the same name shadows it ordinarily. Endowed authority
 * and authored args cross the boundary deep-frozen.
 */
export function wrapFnAsModule(funcDecl: NormNode): NormNode {
  if (declaredFunction(funcDecl) === undefined) {
    throw new Error(`wrapFnAsModule expects a function declaration NF node, got ${funcDecl.kind}`);
  }
  const target = VarDecl.is(funcDecl) ? VarDecl.target(funcDecl) : undefined;
  // `declaredFunction` admits only an identifier-bound `const`.
  const name = FuncDecl.is(funcDecl)
    ? FuncDecl.name(funcDecl)
    : target !== undefined && Ident.is(target)
      ? Ident.name(target)
      : "";
  const ident: NormNode = {
    kind: "Ident",
    atoms: [name],
    children: [],
    id: synthId(`Ident:${name}:${funcDecl.id}`),
  };
  const exprStmt: NormNode = {
    kind: "ExprStmt",
    atoms: [],
    children: [ident],
    id: synthId(`ExprStmt:${funcDecl.id}`),
  };
  return {
    kind: "Module",
    atoms: [],
    children: [funcDecl, exprStmt],
    id: synthId(`Module:${funcDecl.id}`),
  };
}
