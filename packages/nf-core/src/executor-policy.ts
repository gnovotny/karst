import type { NodeLike } from "./schema/node-family";
import { isServerModuleExport, isServerTierFunction } from "./tier";

/** The executor authority inherited by every node below one normalized top level. */
export type AmbientAuthorityPolicy =
  | "compiled-client-open"
  | "server-module-permissive"
  | "injected-only";

/**
 * Derive the default authority for a normalized top level. Server callables
 * default to the permissive server-module tier. A module-level
 * `"use interpreter"` constraint is enforced later by NF qualification;
 * a TypeScript annotation or NF representation never narrows authority here.
 */
export function ambientAuthorityPolicyForTop(top: NodeLike): AmbientAuthorityPolicy {
  if (top.kind === "FuncDecl") {
    return isServerTierFunction(top) ? "server-module-permissive" : "compiled-client-open";
  }
  // Split kind: InlineServerFunction cannot reach here (never a top level: it is legal only in
  // expression positions; as a bare validation root either policy leaves client callables closed).
  if (top.kind === "InlineServerCallableDecl") {
    return "server-module-permissive";
  }
  // A class's members are ordinary module code, as a plain function's body is.
  if (
    top.kind === "ComponentDecl" ||
    top.kind === "ClassDecl" ||
    top.kind === "EnumDecl" ||
    top.kind === "ExprStmt" ||
    top.kind === "If" ||
    top.kind === "While" ||
    top.kind === "ForOf" ||
    top.kind === "For" ||
    top.kind === "SwitchStmt" ||
    top.kind === "Throw" ||
    top.kind === "Try" ||
    top.kind === "Return" ||
    top.kind === "Break" ||
    top.kind === "Continue"
  ) {
    return "compiled-client-open";
  }
  if (top.kind === "VarDecl") {
    return isServerModuleExport(top) ? "server-module-permissive" : "compiled-client-open";
  }
  return "injected-only";
}
