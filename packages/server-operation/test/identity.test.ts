/**
 * Host-minted InvocationId; no process-global registry.
 */
import { describe, expect, it } from "vitest";

import * as pub from "../src/index";
import { callableIdentityKey } from "../src/index";
import * as hostSurface from "../src/host-surface";
import { isInvocationId, mintInvocationId } from "../src/host-surface";

describe("InvocationId", () => {
  it("mints branded ids without a process-global registry", () => {
    const id = mintInvocationId("inv:1");
    expect(isInvocationId(id)).toBe(true);
    expect(String(id)).toBe("inv:1");
    // Same raw string may be branded again — uniqueness is per-host, not global.
    const again = mintInvocationId("inv:1");
    expect(String(again)).toBe("inv:1");
  });

  it("isInvocationId is nominal only (not a trust boundary)", () => {
    expect(isInvocationId("inv:forged")).toBe(true); // non-empty string
    expect(isInvocationId("")).toBe(false);
    expect(isInvocationId(1)).toBe(false);
  });

  it("callableIdentityKey domain-separates callableId containing @", () => {
    const key = callableIdentityKey({ callableId: "a@b", version: "1" });
    expect(key).not.toBe(callableIdentityKey({ callableId: "a", version: "b@1" }));
    expect(key).toBe(callableIdentityKey({ callableId: "a@b", version: "1" }));
  });

  it("public . barrel does not export mint or test-reset for InvocationId", () => {
    expect(pub).not.toHaveProperty("mintInvocationId");
    expect(pub).not.toHaveProperty("asInvocationId");
    expect(pub).not.toHaveProperty("resetInvocationIdRegistryForTests");
    expect(pub).not.toHaveProperty("isInvocationId");
    expect(typeof pub.callableIdentityKey).toBe("function");
    // Host surface has the mint + nominal helper.
    expect(typeof hostSurface.mintInvocationId).toBe("function");
    expect(typeof hostSurface.isInvocationId).toBe("function");
  });
});
