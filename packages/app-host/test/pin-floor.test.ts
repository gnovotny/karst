/**
 * `canPin`: retention reach ∧ not older than the shape floor.
 * Sources are injected. V1 floor is null and retention is keep-forever; these
 * fixtures exercise the refusals.
 */
import { describe, expect, it } from "vitest";

import {
  canPin,
  keepForever,
  noFloor,
  type PinRefusal,
  type RetentionSource,
  type ShapeFloorSource,
} from "../src/pin-floor.js";

// Raw pg "hi/lo" LSNs in ascending commit order.
const LSN_OLD = "0/16B3748";
const LSN_MID = "0/2A000000";
const LSN_NEW = "1/00000010";

const activations: Record<string, string> = {
  vOld: LSN_OLD,
  vMid: LSN_MID,
  vNew: LSN_NEW,
};
const lsnOf = (v: string): Promise<string | null> => Promise.resolve(activations[v] ?? null);

const floorAt = (lsn: string): ShapeFloorSource => ({ floorLsn: () => Promise.resolve(lsn) });
const unreachable: RetentionSource = { withinReach: () => Promise.resolve(false) };

describe("canPin (the behavior × data-shape matrix)", () => {
  it("V1 constants (noFloor + keepForever) admit every activated version", async () => {
    for (const v of ["vOld", "vMid", "vNew"]) {
      expect(await canPin(v, lsnOf, { floor: noFloor, retention: keepForever })).toBeNull();
    }
  });

  it("a version activated BELOW the shape floor refuses below-shape-floor", async () => {
    const refusal = await canPin("vOld", lsnOf, {
      floor: floorAt(LSN_MID),
      retention: keepForever,
    });
    expect(refusal).toEqual<PinRefusal>({ v: "vOld", detail: "below-shape-floor" });
  });

  it("a version AT or ABOVE the floor is admitted (floor is inclusive)", async () => {
    const at = await canPin("vMid", lsnOf, { floor: floorAt(LSN_MID), retention: keepForever });
    const above = await canPin("vNew", lsnOf, { floor: floorAt(LSN_MID), retention: keepForever });
    expect(at).toBeNull();
    expect(above).toBeNull();
  });

  it("floor comparison is LSN-ordered, not lexical on the raw form", async () => {
    // Raw strings would sort "1/00000010" < "0/2A000000" lexically? No — but
    // "0/16B3748" vs "0/2A000000" DO mis-order lexically on the raw form
    // (shorter lo segment). The predicate must order by normalized LSN.
    const refusal = await canPin("vNew", lsnOf, {
      floor: floorAt(LSN_OLD),
      retention: keepForever,
    });
    expect(refusal).toBeNull();
  });

  it("mixed raw and pre-normalized LSN forms compare correctly", async () => {
    const normalizedFloor: ShapeFloorSource = {
      // the floor source may hand back an already-normalized 16-hex value
      floorLsn: () => Promise.resolve("000000002a000000"),
    };
    const below = await canPin("vOld", lsnOf, { floor: normalizedFloor, retention: keepForever });
    const above = await canPin("vNew", lsnOf, { floor: normalizedFloor, retention: keepForever });
    expect(below?.detail).toBe("below-shape-floor");
    expect(above).toBeNull();
  });

  it("outside the retention horizon refuses outside-retention-horizon (only the retention horizon refuses)", async () => {
    const refusal = await canPin("vMid", lsnOf, { floor: noFloor, retention: unreachable });
    expect(refusal).toEqual<PinRefusal>({ v: "vMid", detail: "outside-retention-horizon" });
  });

  it("both prongs failing → the shape floor wins (below-floor is A10 restore-at-T territory)", async () => {
    const refusal = await canPin("vOld", lsnOf, {
      floor: floorAt(LSN_MID),
      retention: unreachable,
    });
    expect(refusal?.detail).toBe("below-shape-floor");
  });

  it("a floor with NO recorded activation LSN for v fails CLOSED (no-activation-lsn)", async () => {
    const refusal = await canPin("vUnknown", lsnOf, {
      floor: floorAt(LSN_MID),
      retention: keepForever,
    });
    expect(refusal).toEqual<PinRefusal>({ v: "vUnknown", detail: "no-activation-lsn" });
  });

  it("no floor + unknown activation is still admitted (nothing to prove against)", async () => {
    expect(await canPin("vUnknown", lsnOf, { floor: noFloor, retention: keepForever })).toBeNull();
  });
});

describe("LSN strictness (mixed forms must not fail open)", () => {
  it("an UPPERCASE pre-normalized floor still orders numerically (was fail-open lexical)", async () => {
    // activation 0/A0000000 (= …a0000000) is numerically BELOW floor …B0000000,
    // but lexically "a" > "B" — the old byte-trust admitted it.
    const lsnOf = () => Promise.resolve("0/A0000000");
    const floor: ShapeFloorSource = { floorLsn: () => Promise.resolve("00000000B0000000") };
    const refusal = await canPin("vX", lsnOf, { floor, retention: keepForever });
    expect(refusal?.detail).toBe("below-shape-floor");
  });

  it("malformed no-slash LSNs fail CLOSED (loud throw), never mis-order", async () => {
    for (const bad of ["b0000000", "xyz", "", "00000000b000000", "0/1/2"]) {
      const floor: ShapeFloorSource = { floorLsn: () => Promise.resolve(bad) };
      await expect(
        canPin("vX", () => Promise.resolve("0/1"), { floor, retention: keepForever }),
      ).rejects.toThrow(/LSN/);
    }
  });
});
