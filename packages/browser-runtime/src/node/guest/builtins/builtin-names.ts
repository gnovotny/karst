// node's builtin module names: what `require("node:module").builtinModules` lists in node v26,
// whether or not node-worker implements the module. A program asking whether a name is a builtin
// is deciding whether to look in node_modules, so the answer is node's; a builtin node-worker
// lacks fails to load with a coded error rather than resolving to a package of the same name.
import { nodePrimordials as p } from "../node-primordials";
import { NODE_BUILTIN_MODULES } from "./builtin-modules";

export { NODE_BUILTIN_MODULES };

/**
 * The builtin `id` names, without its `node:` scheme, or undefined when node has no such builtin.
 * `"sea"` is not one (node resolves it as a package); `"node:sea"` is.
 */
export function nodeBuiltinName(id: string): string | undefined {
  if (p.StringPrototypeStartsWith(id, "node:")) {
    const bare = p.StringPrototypeSlice(id, "node:".length);
    // `node:node:sea` is no builtin: the scheme is stripped once.
    if (p.StringPrototypeStartsWith(bare, "node:")) return undefined;
    return p.ArrayPrototypeIncludes(NODE_BUILTIN_MODULES, bare) ||
      p.ArrayPrototypeIncludes(NODE_BUILTIN_MODULES, id)
      ? bare
      : undefined;
  }
  return p.ArrayPrototypeIncludes(NODE_BUILTIN_MODULES, id) ? id : undefined;
}

/** A node builtin node-worker does not implement: a coded failure, never a package lookup. */
export function unsupportedBuiltin(id: string): Error {
  return p.ObjectAssign(
    new Error(`node-worker does not implement the node builtin module '${id}'`),
    {
      code: "ERR_BROWSER_NODE_UNSUPPORTED_BUILTIN",
    },
  );
}

/** node's error for a `node:` id that names no builtin. */
export function unknownBuiltin(id: string): Error {
  return p.ObjectAssign(new TypeError(`No such built-in module: ${id}`), {
    code: "ERR_UNKNOWN_BUILTIN_MODULE",
  });
}
