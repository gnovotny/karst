import { types as t } from "@babel/core";

import type { ClientInjectedBinding } from "./contracts";

declare const chosenLocalBrand: unique symbol;

/**
 * A binding the compiler created. The only constructors are the pick
 * functions in this file — a raw `t.identifier("_$at")` is not one.
 */
export type ChosenLocal = string & { readonly [chosenLocalBrand]: typeof chosenLocalBrand };

/** The names a pick must avoid; only membership is read. */
export type TakenNames = Pick<ReadonlySet<string>, "has">;

export function pickOccupiedLocal(taken: TakenNames, preferred: string): ChosenLocal {
  if (!taken.has(preferred)) return preferred as ChosenLocal;
  const base = preferred.startsWith("_$") ? preferred : `_${"$"}${preferred}`;
  if (!taken.has(base)) return base as ChosenLocal;
  let i = 2;
  while (taken.has(`${base}${i}`)) i += 1;
  return `${base}${i}` as ChosenLocal;
}

/**
 * Occupancy for a wrap-injected client method that appears in a scope the
 * author can bind into. The preferred spelling is the wrap key. If that
 * is taken, the successor includes `tag` as a per-declaration hint —
 * uniqueness across chunks is allocated at merge, not by the 8-hex tag.
 */
export function pickClientInjectedLocal(
  taken: ReadonlySet<string>,
  method: ClientInjectedBinding,
  tag: string,
): ChosenLocal {
  if (!taken.has(method)) return method as ChosenLocal;
  return pickOccupiedLocal(taken, `${method}$${tag}`);
}

export function compilerIdent(name: ChosenLocal): t.Identifier {
  return t.identifier(name);
}

/**
 * Identifier for a wrap-injected client key (destructure key or alias RHS).
 * These spellings are the `client` object's API, not occupancy-chosen locals.
 */
export function wrapMethodIdent(method: ClientInjectedBinding): t.Identifier {
  return t.identifier(method);
}

export function collectBoundNames(
  programScope: { readonly bindings: Record<string, unknown> },
  traverse: (visitor: object) => void,
): Set<string> {
  const names = new Set<string>(Object.keys(programScope.bindings));
  traverse({
    Scopable(inner: { scope: { bindings: Record<string, unknown> } }) {
      for (const name of Object.keys(inner.scope.bindings)) names.add(name);
    },
  });
  return names;
}
