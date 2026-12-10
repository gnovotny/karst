/**
 * Values a relaxed instance mints for its host: exposed
 * interpreted closures (`exposeClosureHandle`) and host `Error` projections
 * of authored errors (`hostErrorFor`). Strict crossings (`rebuildIn`,
 * `deepFreeze`) refuse them with KST_RELAXED_VALUE_AT_STRICT_CROSSING: crossing profiles cannot authorize
 * calling a raw relaxed closure or freezing its live projection in place.
 *
 * Host objects the relaxed instance merely reads (application state, DOM,
 * `window`) are not marked. Strict crossings copy and freeze ordinary data
 * graphs; accessors and unsupported host values refuse through that adapter.
 */
const RELAXED_MINTED = new WeakSet<object>();
const STRICT_MINTED = new WeakSet<object>();

/** A callable the strict evaluator exposed through its host's lifetime-bound ABI. */
export function brandStrictMinted(value: object): void {
  STRICT_MINTED.add(value);
}
export function isStrictMinted(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    STRICT_MINTED.has(value)
  );
}

export function brandRelaxedMinted(value: object): void {
  RELAXED_MINTED.add(value);
}

export function isRelaxedMinted(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    RELAXED_MINTED.has(value)
  );
}

/**
 * The mint registry: every minted class constructor and its minted prototype
 * (relaxed `ClassDecl` evaluation). Narrow reads of `constructor` and
 * `prototype` admit only values in it, by identity; strict crossings read it
 * to recognize class instances.
 */
const CLASS_MINTED = new WeakSet<object>();

export function brandClassMinted(value: object): void {
  CLASS_MINTED.add(value);
}

export function isClassMinted(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    CLASS_MINTED.has(value)
  );
}
