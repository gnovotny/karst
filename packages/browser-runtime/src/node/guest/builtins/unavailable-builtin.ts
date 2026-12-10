// Builtins and members browser-node keeps only as names, because no Karst run reaches them
// (`docs/specs/browser-runtime.md#node-layer`): the module loads, as node's does, and each removed member refuses with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE
// `member-unavailable` when called or constructed. Members Karst's own code or its packages
// read are served as given.
import { layerRefusal } from "../layer-refusal";
import { NODE_BUILTIN_EXPORTS } from "./builtin-exports";

/** A member `subject` (`module.member`) that refuses when called or constructed. */
export function unavailableMember(subject: string): any {
  // A `function`, not an arrow: `new zlib.Gzip()` refuses coded too.
  return function refuse() {
    throw layerRefusal("member-unavailable", subject);
  };
}

/** Builtin `id`: `kept` as given, and every other member node exports refusing. */
export function unavailableBuiltin(
  id: string,
  kept: Record<string, unknown> = {},
): Record<string, unknown> {
  const module: Record<string, unknown> = {};
  for (const name of NODE_BUILTIN_EXPORTS[id] ?? []) {
    if (!(name in kept)) module[name] = unavailableMember(`${id}.${name}`);
  }
  return Object.assign(module, kept);
}
