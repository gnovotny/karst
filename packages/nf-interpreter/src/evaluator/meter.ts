import type { NormKind, NormNode } from "@karst/nf-core";
import { FUEL_COST } from "@karst/nf-core";

import { InterpError } from "./errors";

export type TraceEntry = readonly [label: string, cost: number];

/**
 * Allocation-observation labels — closed vocabulary, versioned with
 * interpreter coverage. `"observer"` is additive growth (scoped-DOM /
 * sensor subscription budget) — units are subscription
 * counts (1 per site), not host bytes.
 */
export type AllocLabel = "array" | "object" | "string" | "closure" | "observer";

/**
 * Observation-only allocation hook. `units`
 * are IR-derived quantities (elements, properties, UTF-16 code units, 1 per
 * closure) — never host bytes, so the event stream is deterministic the way
 * fuel is. May throw: that is the enforcement seam; the interpreter
 * propagates. Pricing, budgets, and stdlib-native coverage are host policy.
 */
export type AllocHook = (label: AllocLabel, units: number, node: NormNode) => void;

/**
 * Deterministic fuel meter (docs/specs/product-invariants.md#semantic-metering; costs are `FUEL_COST`). Charges are a pure function of
 * the IR being evaluated; exhaustion aborts with a quarantining KST_FUEL_EXHAUSTED that
 * names the offending expression. One meter may span several evaluations
 * (`pure` inherits the calling meter).
 */
export class FuelMeter {
  private _used = 0;
  private readonly _trace: TraceEntry[] | undefined;

  constructor(
    readonly budget: number,
    trace = false,
  ) {
    this._trace = trace ? [] : undefined;
  }

  get used(): number {
    return this._used;
  }

  get trace(): readonly TraceEntry[] | undefined {
    return this._trace;
  }

  /** Table charge on evaluation entry (plus structural surcharge, same entry). */
  charge(kind: NormKind, node: NormNode, surcharge = 0): void {
    this.spend(kind, FUEL_COST[kind] + surcharge, node);
  }

  /** Non-kind charges: loop back-edges, iterator steps, capability calls. */
  chargeLabel(label: string, cost: number, node: NormNode): void {
    this.spend(label, cost, node);
  }

  private spend(label: string, cost: number, node: NormNode): void {
    this._used += cost;
    this._trace?.push([label, cost]);
    if (this._used > this.budget) {
      this._used = this.budget; // clamp: abort happens *at* exhaustion
      throw new InterpError(
        "KST_FUEL_EXHAUSTED",
        `fuel exhausted at ${node.kind} (budget ${this.budget})`,
        node,
        this.budget,
      );
    }
  }
}
