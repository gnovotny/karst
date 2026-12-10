import { transformSync } from "@babel/core";
import { sha256Hex } from "@karst/crypto";

import type { SlotId } from "@karst/atlas";

import { ClientCompileError } from "./contracts";
import { collectBoundNames, pickOccupiedLocal } from "./occupancy";

/** `$` + 8 hex is the +9-column shift on `_tmpl$` → `_tmpl$$deadbeef`. */
const TAGGED_NAME = /\$[0-9a-f]{8}$/;

export function declarationTag(def: SlotId): string {
  return sha256Hex(def).slice(0, 8);
}

type ProgramPath = {
  scope: {
    bindings: Record<string, { kind: string }>;
    rename: (from: string, to: string) => void;
  };
  traverse: (visitor: object) => void;
};

/** Rename every non-import module-scope binding by appending `$${tag}`. */
export function tagProgramScope(
  path: ProgramPath,
  tag: string,
  mode: "all" | "templates" = "all",
): void {
  const names = Object.keys(path.scope.bindings).filter(
    (name) =>
      path.scope.bindings[name]!.kind !== "module" &&
      !TAGGED_NAME.test(name) &&
      (mode !== "templates" || name.startsWith("_tmpl$")),
  );
  if (names.length === 0) return;
  const suffix = `$${tag}`;
  const taken = collectBoundNames(path.scope, (visitor) => path.traverse(visitor));
  for (const name of names) {
    const preferred = `${name}${suffix}`;
    const chosen = pickOccupiedLocal(taken, preferred);
    taken.add(chosen);
    if (chosen !== name) path.scope.rename(name, chosen);
  }
}

/**
 * Suffix every module-scope binding (the backend's `_tmpl$`, not imports) with
 * `$${tag}`. Already-tagged names are left alone, so the pass is a no-op on
 * its own output. Invoked after the JSX backend.
 */
export function tagModuleScope(
  code: string,
  tag: string,
  slot: SlotId = "<tagModuleScope>",
): string {
  let result;
  try {
    result = transformSync(code, {
      babelrc: false,
      configFile: false,
      filename: "module-scope.tsx",
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
      plugins: [
        () => ({
          visitor: {
            Program(path: ProgramPath) {
              tagProgramScope(path, tag);
            },
          },
        }),
      ],
    });
  } catch (e) {
    if (e instanceof ClientCompileError) throw e;
    throw new ClientCompileError(slot, "tag", e instanceof Error ? e.message : String(e), e);
  }
  if (result?.code == null) {
    throw new ClientCompileError(slot, "tag", "tagModuleScope: babel produced no code");
  }
  return result.code.replace(/export default client =>/g, "export default (client) =>");
}
