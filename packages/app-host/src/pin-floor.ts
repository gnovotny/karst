/**
 * `canPin`: `v` within retention reach ∧ not older
 * than the shape floor. Sources are injected. V1 both
 * prongs are constants ({@link noFloor}, {@link keepForever}). A refusal carries a closed detail
 * token; its only reader, pin-policy admission, refuses the policy KST_PIN_POLICY_INVALID
 * `canpin-refused`.
 */
import { normalizeLsn } from "@karst/server-operation/query";

/**
 * The activation LSN of the oldest shape form not yet contracted — the floor
 * below which no live pin may reach. `null` = no floor (V1 constant; real
 * source arrives with a plan-run ledger).
 */
export interface ShapeFloorSource {
  floorLsn(): Promise<string | null>;
}

/** Retention reach for a version's artifact lineage. V1: keep-forever. */
export interface RetentionSource {
  withinReach(v: string): Promise<boolean>;
}

export type PinRefusal = {
  readonly v: string;
  readonly detail: "below-shape-floor" | "no-activation-lsn" | "outside-retention-horizon";
};

/** V1 constant floor: nothing has ever been contracted, so no floor exists. */
export const noFloor: ShapeFloorSource = { floorLsn: () => Promise.resolve(null) };

/** V1 constant retention: keep-forever — the horizon never refuses. */
export const keepForever: RetentionSource = { withinReach: () => Promise.resolve(true) };

/**
 * Accept both raw pg `"hi/lo"` and already-normalized 16-hex LSN spellings —
 * STRICTLY. Anything else throws (fail-closed): a malformed LSN from a floor
 * or activation source is a contract break, and byte-trusting it can misorder
 * (e.g. an uppercase normalized form comparing lexically against lowercase).
 */
const RAW_LSN = /^[0-9a-fA-F]{1,8}\/[0-9a-fA-F]{1,8}$/;
const NORMALIZED_LSN = /^[0-9a-fA-F]{16}$/;
function asOrderedLsn(lsn: string): string {
  if (RAW_LSN.test(lsn)) return normalizeLsn(lsn);
  if (NORMALIZED_LSN.test(lsn)) return lsn.toLowerCase();
  throw new Error(
    `canPin: malformed LSN ${JSON.stringify(lsn)} — expected "hi/lo" or 16-hex normalized form`,
  );
}

/**
 * `null` ⇒ the pin is admissible; otherwise the refusal. Ordering when
 * both prongs fail: the shape floor wins — below-floor territory belongs to
 * A10 `restore-at-T` regardless of what retention would say. With a floor
 * present, a version with NO recorded activation LSN fails CLOSED (doubt
 * resolves toward refusal): admissibility cannot be proven.
 */
export async function canPin(
  v: string,
  activationLsnOf: (v: string) => Promise<string | null>,
  sources: { readonly floor: ShapeFloorSource; readonly retention: RetentionSource },
): Promise<PinRefusal | null> {
  const floor = await sources.floor.floorLsn();
  if (floor !== null) {
    const activation = await activationLsnOf(v);
    if (activation === null) return { v, detail: "no-activation-lsn" };
    if (asOrderedLsn(activation) < asOrderedLsn(floor)) return { v, detail: "below-shape-floor" };
  }
  if (!(await sources.retention.withinReach(v))) {
    return { v, detail: "outside-retention-horizon" };
  }
  return null;
}
