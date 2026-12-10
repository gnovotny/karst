/**
 * Module stems and the declaration node id `decl:<module stem>#<name>`. A leaf both contracts
 * import: the application projection's node ids (`application-projection-contract.ts`) and a
 * placement's JSX parent (`source-target-contract.ts`), which the projection contract imports.
 */
import { isCanonicalProjectModulePath, isIdentAtom } from "@karst/nf-core";

/** A declaration node id as `formatApplicationNodeIdV1` spells it. */
export type ApplicationDeclarationIdV1 = `decl:${string}#${string}`;

/** The module path a stem names, without its extension: `a/b` is `src/a/b`, `/lib/b` is `lib/b`. */
const stemBase = (stem: string) => (stem.startsWith("/") ? stem.slice(1) : `src/${stem}`);

/**
 * Whether `value` is a module stem: a project module path without its `.ts` / `.tsx` extension, with
 * a leading `src/` removed (`src/customers/index.tsx` is `customers/index`) and any other path
 * kept behind a leading `/` (`lib/badge.tsx` is `/lib/badge`) (`[HUMAN]` 2026-10-25). The two forms
 * cannot collide, and `/src/…` is not a stem, so each module has one. Stems are unique because the
 * save gate refuses `.ts` / `.tsx` twins (KST_MODULE_PATH_INVALID `module-twin`).
 */
export function isApplicationModuleStemV1(value: string): boolean {
  const base = stemBase(value);
  return (
    !(value.startsWith("/") && base.startsWith("src/")) &&
    base.split("/").every((segment) => segment.length > 0) &&
    isCanonicalProjectModulePath(`${base}.tsx`)
  );
}

/** The stem of project module `path` (`src/a/b.tsx` is `a/b`, `lib/b.ts` is `/lib/b`), or undefined when it is not a module path. */
export function applicationModuleStemV1(path: string): string | undefined {
  if (!isCanonicalProjectModulePath(path)) return undefined;
  const base = path.replace(/\.tsx?$/u, "");
  const stem = base.startsWith("src/") ? base.slice("src/".length) : `/${base}`;
  return isApplicationModuleStemV1(stem) ? stem : undefined;
}

/** The stem and name of declaration node id `value`, or undefined when it is not one. */
export function parseApplicationDeclarationIdV1(
  value: string,
): Readonly<{ stem: string; name: string }> | undefined {
  if (!value.startsWith("decl:")) return undefined;
  // Module stems hold no `#`, so the first one ends the stem.
  const rest = value.slice("decl:".length);
  const hash = rest.indexOf("#");
  if (hash < 0) return undefined;
  const stem = rest.slice(0, hash);
  const name = rest.slice(hash + 1);
  return isApplicationModuleStemV1(stem) && isIdentAtom(name)
    ? Object.freeze({ stem, name })
    : undefined;
}
