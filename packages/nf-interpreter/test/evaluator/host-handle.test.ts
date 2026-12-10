/**
 * Typed opaque host handles (#62).
 * A capability hands interpreted code a reference to host-owned state without
 * exposing any host object. Pins: zero behavior when unused (pattern),
 * prototype opacity, identity + meta confinement, forgery
 * refusal, and cross-boundary identity (not clone).
 */
import { describe, expect, it } from "vitest";

import { hostHandleMeta, isHostHandle, mintHostHandle } from "../../src/evaluator/index";
import { expectCode, run, val } from "./helpers";

const h = () => mintHostHandle({ brand: "scoped-dom", epoch: 1, key: "el-1" });

describe("host-handle: zero behavior change when unused", () => {
  it("value and fuel identical with and without a handle in capabilities", async () => {
    const src = "1 + 2";
    const bare = await run(src, {});
    const hooked = await run(src, { capabilities: { part: h() } });
    expect(hooked.value).toEqual(bare.value);
    expect(hooked.fuelUsed).toBe(bare.fuelUsed);
  });
});

describe("host-handle: prototype opacity", () => {
  it("has no own properties and a frozen, empty, null-rooted prototype", () => {
    const handle = h();
    expect(Object.getOwnPropertyNames(handle)).toEqual([]);
    const proto = Object.getPrototypeOf(handle) as object;
    expect(Object.getOwnPropertyNames(proto)).toEqual([]);
    expect(Object.getPrototypeOf(proto)).toBeNull();
    expect(Object.isFrozen(handle)).toBe(true);
    expect(Object.isFrozen(proto)).toBe(true);
  });

  it("interpreted member reads return undefined; mutation throws (frozen)", async () => {
    expect(await val("handle.parentNode", { capabilities: { handle: h() } })).toBeUndefined();
    await expectCode("handle.x = 1", "KST_FROZEN_VALUE_MUTATED", { capabilities: { handle: h() } });
  });
});

describe("host-handle: identity + meta confinement", () => {
  it("identity is per-mint; meta is unreachable from the value", () => {
    const a = h();
    const b = h();
    expect(a === a).toBe(true);
    expect(a === b).toBe(false);
    expect(hostHandleMeta(a)).toEqual({ brand: "scoped-dom", epoch: 1, key: "el-1" });
    expect((a as Record<string, unknown>).epoch).toBeUndefined();
  });

  it("forgery fails: plain objects are not handles", () => {
    expect(isHostHandle({ brand: "scoped-dom", epoch: 1, key: "el-1" })).toBe(false);
  });

  it("crosses the boundary by identity, not by clone", async () => {
    const handle = h();
    const echo = await run("echo(handle)", {
      capabilities: { handle, echo: (v: unknown) => v },
    });
    expect(hostHandleMeta(echo.value)).toBeDefined();
    expect(echo.value).toBe(handle);
  });
});
