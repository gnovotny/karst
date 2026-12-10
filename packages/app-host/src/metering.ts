/**
 * Host budget policy. `allocPerRequest` is the interpreter request
 * axis; `residueDeadlineMs` is the ops-grade module/worker ceiling.
 * Never blur the two.
 */
import type { Meters } from "./record.js";

export interface LinkedInvocationMeters {
  readonly fuelUsed: number;
  readonly allocUnits: number;
}

/** Read the optional meter payload on a linked result or linked failure. */
export function linkedMetersOf(value: unknown): LinkedInvocationMeters | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const meters =
    (value as { readonly meters?: unknown }).meters ??
    (value as { readonly linkedMeters?: unknown }).linkedMeters;
  if (typeof meters !== "object" || meters === null) return undefined;
  const fuelUsed = (meters as { readonly fuelUsed?: unknown }).fuelUsed;
  const allocUnits = (meters as { readonly allocUnits?: unknown }).allocUnits;
  return typeof fuelUsed === "number" &&
    Number.isFinite(fuelUsed) &&
    fuelUsed >= 0 &&
    typeof allocUnits === "number" &&
    Number.isFinite(allocUnits) &&
    allocUnits >= 0
    ? { fuelUsed, allocUnits }
    : undefined;
}

export interface HostBudgets {
  /** Aggregate per-request allocation ceiling. */
  readonly allocPerRequest: number;
  /** Ops-grade module/worker wall-clock deadline (ms) — historical field name. */
  readonly residueDeadlineMs: number;
}

/**
 * A coded allocation abort — the thrown shape the host's `faultOf` reads
 * (`.code` + `.fault`). Two variants, never blurred (metering honesty):
 *
 *   KST_ALLOCATION_EXHAUSTED — interpreted server code's allocation budget, **semantics**-grade,
 *             `quarantine: true` (the alloc analogue of fuel-exhaustion KST_FUEL_EXHAUSTED).
 *   KST_REQUEST_ALLOCATION_LIMIT_EXCEEDED — per-request ceiling, **ops**-grade (fan-out cannot amplify the
 *             meter). Not a node quarantine — the *request* is over.
 */
export class MeterAbort extends Error {
  readonly code: "KST_ALLOCATION_EXHAUSTED" | "KST_REQUEST_ALLOCATION_LIMIT_EXCEEDED";
  readonly fault = "user" as const;
  /** True only for the semantics-grade interpreted-code abort (quarantine-not-retry). */
  readonly quarantine: boolean;
  readonly repair?: string;

  constructor(
    code: "KST_ALLOCATION_EXHAUSTED" | "KST_REQUEST_ALLOCATION_LIMIT_EXCEEDED",
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = "MeterAbort";
    this.code = code;
    this.quarantine = code === "KST_ALLOCATION_EXHAUSTED";
    if (code === "KST_ALLOCATION_EXHAUSTED") this.repair = "reduce-iteration-or-split-node";
  }
}

/** A linked invocation reported a usage count no evaluation produces: a host defect, not the request's. */
function invalidUsage(detail: string): never {
  throw Object.assign(new Error(`KST_INTERNAL_FAULT: ${detail}`), {
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    repair: { id: "report-system-fault", params: { reason: "invalid-meter-usage" } },
  });
}

/** Monotonic wall-clock source (ms). Injectable so a test can pin wallMs. */
type Clock = () => number;

/**
 * The per-request meter. One instance spans a single served request and
 * folds each linked worker invocation's fuel and allocation into request-wide
 * totals, throwing a coded {@link MeterAbort} (KST_REQUEST_ALLOCATION_LIMIT_EXCEEDED) when allocation crosses
 * the request ceiling, so fan-out cannot amplify it. Wall-clock is kept out of
 * both semantic axes.
 *
 * `meters` is the accounting stamped on the request record: `fuelUsed` and
 * `allocUnits` from the linked invocations, and `wallMs` the elapsed request
 * wall (ops-grade residue signal, not a semantics axis).
 */
export class RequestMeter {
  readonly #budgets: HostBudgets;
  readonly #clock: Clock;
  readonly #startWall: number;
  #allocUnits = 0;
  #fuelUsed = 0;

  constructor(budgets: HostBudgets, clock: Clock = () => performance.now()) {
    this.#budgets = budgets;
    this.#clock = clock;
    this.#startWall = clock();
  }

  /** Fold a completed evaluation's fuel into the request meters. */
  addFuel(units: number): void {
    if (!Number.isFinite(units) || units < 0)
      invalidUsage(`invalid invocation fuel usage: ${units}`);
    this.#fuelUsed += units;
  }

  /**
   * Fold allocation charged inside the admitted linked worker. The worker has
   * already enforced its profile's per-invocation budget; this boundary owns
   * the host request-wide ceiling so worker allocation cannot disappear from a
   * request record or amplify across fan-out.
   */
  addAllocation(units: number): void {
    if (!Number.isFinite(units) || units < 0)
      invalidUsage(`invalid invocation allocation usage: ${units}`);
    this.#allocUnits += units;
    if (this.#allocUnits > this.#budgets.allocPerRequest) {
      throw new MeterAbort(
        "KST_REQUEST_ALLOCATION_LIMIT_EXCEEDED",
        `per-request allocation ceiling exceeded: ${this.#allocUnits} units past the ${this.#budgets.allocPerRequest}-unit request ceiling`,
      );
    }
  }

  /** Fold one linked worker invocation, preserving the worker's two axes. */
  addLinkedInvocation(meters: { readonly fuelUsed: number; readonly allocUnits: number }): void {
    this.addFuel(meters.fuelUsed);
    this.addAllocation(meters.allocUnits);
  }

  /** The accounting stamped on the request record. `wallMs` is live elapsed. */
  get meters(): Meters {
    return {
      fuelUsed: this.#fuelUsed,
      allocUnits: this.#allocUnits,
      wallMs: Math.max(0, Math.round(this.#clock() - this.#startWall)),
    };
  }
}
