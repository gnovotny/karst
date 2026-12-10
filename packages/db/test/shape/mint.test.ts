import { describe, expect, it } from "vitest";
import { mintRowId } from "@karst/db/shape";

/**
 * Deterministic id mint. UUIDv8, sha256-derived from
 * `${mutationId}\x00${counter}` — content-free of row data, never wall-clock
 * ordered, so client and server mint the same id for the same (mutationId,
 * counter) pair (optimism identity).
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("mintRowId", () => {
  it("same (mutationId, counter) → same UUID on client and server (optimism identity)", () => {
    expect(mintRowId("mut-abc", 0)).toBe(mintRowId("mut-abc", 0));
  });

  it("is a valid RFC-4122-shaped UUID with version nibble 8 (deterministic custom mint)", () => {
    const id = mintRowId("mut-abc", 0);
    expect(id).toMatch(UUID_RE);
    // version nibble: first hex digit of the third dash-group.
    expect(id.split("-")[2][0]).toBe("8");
    // RFC variant nibble: first hex digit of the fourth dash-group ∈ {8,9,a,b}.
    expect("89ab").toContain(id.split("-")[3][0]);
  });

  it("distinct counters → distinct ids", () => {
    expect(mintRowId("mut-abc", 0)).not.toBe(mintRowId("mut-abc", 1));
  });

  it("distinct mutationIds → distinct ids", () => {
    expect(mintRowId("mut-abc", 0)).not.toBe(mintRowId("mut-xyz", 0));
  });
});
