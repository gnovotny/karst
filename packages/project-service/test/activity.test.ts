import { describe, expect, it } from "vitest";

import { createProjectActivityBus, type ProjectActivityEventV1 } from "../src/activity.js";

const broadcast: ProjectActivityEventV1 = { kind: "browser-release-broadcast", browsers: 2 };

describe("project activity bus", () => {
  it("isolates a throwing listener from the emitter and from later listeners", () => {
    const bus = createProjectActivityBus();
    const seen: ProjectActivityEventV1[] = [];
    bus.subscribe(() => {
      throw new Error("listener failed");
    });
    bus.subscribe((event) => seen.push(event));

    expect(() => bus.emit(broadcast)).not.toThrow();
    expect(seen).toEqual([broadcast]);
    expect(Object.isFrozen(seen[0])).toBe(true);
  });

  it("stops delivery after unsubscribe", () => {
    const bus = createProjectActivityBus();
    const seen: ProjectActivityEventV1[] = [];
    const unsubscribe = bus.subscribe((event) => seen.push(event));
    bus.emit(broadcast);
    unsubscribe();
    bus.emit(broadcast);
    expect(seen).toHaveLength(1);
  });
});
