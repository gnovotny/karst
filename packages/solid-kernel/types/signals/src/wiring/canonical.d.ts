export declare const UNHASHABLE = "unhashable";
export declare const CANONICAL_BUDGET_EXCEEDED: unique symbol;
/**
 * Host authority for the two JavaScript inspections that have no allocation-free size probe.
 * Implementations own any proportional inspection scratch and return either the exact
 * `Reflect.ownKeys(value)`/`String(value)` result or the budget marker. The journal validates the
 * returned size before retaining or traversing it. A JavaScript `Reflect`/`String` adapter bounds
 * journal-owned memory, not the host's transient process memory.
 */
export interface CanonicalValueInspection {
    ownKeys(value: object, maximumKeys: number): PropertyKey[] | typeof CANONICAL_BUDGET_EXCEEDED;
    bigintToString(value: bigint, maximumCodeUnits: number): string | typeof CANONICAL_BUDGET_EXCEEDED;
}
/**
 * Canonical type-tagged encoding of a reactive value. Refused inputs return
 * the declared marker {@link UNHASHABLE} rather than throwing.
 */
export declare function encodeCanonicalReactiveValue(value: unknown): string;
/**
 * Journal-only bounded canonical hash. The encoding streams into the hash state, which with its
 * bounded digest strings costs 64 bytes; the result equals hashing the whole encoding.
 */
export declare function hashCanonicalReactiveValueWithin(value: unknown, scratchBytes: number, inspection: CanonicalValueInspection, usage?: {
    usedBytes: number;
    attemptedBytes?: number;
}): string | typeof UNHASHABLE | typeof CANONICAL_BUDGET_EXCEEDED;
