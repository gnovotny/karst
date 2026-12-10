import { describe, expect, it } from "vitest";

import { InvocationOccurrence } from "../src/index";
import { mintInvocationId } from "../src/host-surface";

describe("HRD-258 hardening ledger", () => {
  it.skip("HRD-258 · same-stack settlement cannot report acceptance when disposal drops its queued terminal publication", () => {
    const occurrence = new InvocationOccurrence();
    const invocationId = mintInvocationId("inv:s22a-hrd-258");
    let settlement: ReturnType<typeof occurrence.settleSucceeded>;

    occurrence.onStateChange((state) => {
      if (state.status !== "pending") return;
      settlement = occurrence.settleSucceeded(invocationId, { ok: true });
      occurrence.dispose();
    });

    occurrence.run({}, () => invocationId);

    expect(settlement!).toEqual({
      refused: true,
      reason: "disposed-no-late-settlement",
    });
    expect(occurrence.state.status).toBe("pending");
  });
});
