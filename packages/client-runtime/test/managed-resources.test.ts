import { describe, expect, test } from "vitest";

import { ManagedResourceRegistry } from "../src/managed-resources";

describe("ManagedResourceRegistry", () => {
  test("registers only cleanup and release responsibilities under their runtime owner", () => {
    const registry = new ManagedResourceRegistry();
    registry.register("panel", "cleanup", () => undefined);
    registry.register("panel", "release", () => undefined);
    // oxlint-disable-next-line eslint/no-constant-condition -- type-only assertion; the call must never run
    if (false) {
      // @ts-expect-error authored/native timers are not Karst-managed resources
      registry.register("panel", "timer", () => undefined);
    }

    expect(registry.live()).toEqual([
      { owner: "panel", kind: "cleanup" },
      { owner: "panel", kind: "release" },
    ]);
  });

  test("consumes a completed resource without running its finalizer", () => {
    const registry = new ManagedResourceRegistry();
    let releases = 0;
    const token = registry.register("query", "release", () => releases++);

    registry.consume("query", token);

    expect(releases).toBe(0);
    expect(registry.ownerTokens("query")).toEqual([]);
  });

  test("releases one resource once and removes its owner bucket", () => {
    const registry = new ManagedResourceRegistry();
    let releases = 0;
    const token = registry.register("query", "release", () => releases++);

    registry.release("query", token);
    registry.release("query", token);

    expect(releases).toBe(1);
    expect(registry.live()).toEqual([]);
  });

  test("releases an owner LIFO and continues after a failed finalizer", () => {
    const registry = new ManagedResourceRegistry();
    const order: string[] = [];
    registry.register("panel", "cleanup", () => order.push("first"));
    registry.register("panel", "release", () => {
      order.push("broken");
      throw new Error("release failed");
    });
    registry.register("panel", "cleanup", () => order.push("last"));

    const failures = registry.releaseOwner("panel");

    expect(order).toEqual(["last", "broken", "first"]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ owner: "panel", kind: "release" });
    expect(failures[0]!.error).toEqual(new Error("release failed"));
    expect(registry.live()).toEqual([]);
    expect(registry.ownerTokens("panel")).toEqual([]);
    expect(registry.report(new Set())).toEqual([]);

    expect(registry.releaseOwner("panel")).toEqual([]);
    expect(order).toEqual(["last", "broken", "first"]);
  });

  test("reports only managed resources whose runtime owner is gone", () => {
    const registry = new ManagedResourceRegistry();
    registry.register("live", "cleanup", () => undefined);
    registry.register("removed", "release", () => undefined);

    expect(registry.report(new Set(["live"]))).toEqual([{ owner: "removed", kind: "release" }]);
  });

  test("keeps owners isolated and owner release idempotent", () => {
    const registry = new ManagedResourceRegistry();
    const released: string[] = [];
    registry.register("one", "cleanup", () => released.push("one"));
    registry.register("two", "cleanup", () => released.push("two"));

    expect(registry.releaseOwner("one")).toEqual([]);
    expect(registry.releaseOwner("one")).toEqual([]);

    expect(released).toEqual(["one"]);
    expect(registry.live()).toEqual([{ owner: "two", kind: "cleanup" }]);
  });
});
