/** Ambient-authority namespace names that derivation must never treat as project bindings. */

/**
 * Ambient-authority globals: randomness sources, network, host escape.
 * `Date` is not in this set: the clock left the ambient-authority class
 * (`[HUMAN]` 2026-08-16). Determinism is bought by recording the reading,
 * not by refusing `Date.now`.
 */
const INJECTED_ONLY_GLOBALS: ReadonlySet<string> = new Set([
  "eval",
  "Function",
  "globalThis",
  "window",
  "self",
  "global",
  "process",
  "require",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "crypto",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "queueMicrotask",
  "Worker",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "navigator",
  "document",
]);

/**
 * Namespace roots that must reach the ambient-authority gate. `Math` is included
 * even though only `Math.random` is forbidden: deterministic members such as
 * `Math.max` remain ordinary JavaScript, never catalog authority.
 * `Date` stays here after leaving FORBIDDEN_GLOBALS: construction is admitted
 * (`[HUMAN]` 2026-08-15), but `Date.now` / `Date.foo` remains an ordinary
 * unbound namespace and must reach the ambient-authority decision.
 */
export function isAmbientAuthorityNamespaceName(name: string): boolean {
  return name === "Math" || name === "Date" || INJECTED_ONLY_GLOBALS.has(name);
}
