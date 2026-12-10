import { describe, expect, it } from "vitest";

import { hostProcessActivityHooks } from "../src/runtime.js";
import type { ProjectActivityEventV1 } from "../src/activity.js";

/**
 * `hostProcessActivityHooks` wraps the test-only
 * `onHostProcessCreated` / `onRuntimeSuccessorActivated` hooks so they always emit, whatever a
 * test dependency also does. Exercised as a pure mapping here because the real hooks fire only
 * from a slow real-process lifecycle (`local-process-lifecycle.test.ts`).
 */
describe("hostProcessActivityHooks", () => {
  it("emits host-process created for onHostProcessCreated and calls the test dependency", () => {
    const events: ProjectActivityEventV1[] = [];
    const calls: number[] = [];
    const hooks = hostProcessActivityHooks((event) => events.push(event), {
      onHostProcessCreated: (processId) => calls.push(processId),
    });
    hooks.onHostProcessCreated(4321);
    expect(calls).toEqual([4321]);
    expect(events).toEqual([{ kind: "host-process", disposition: "created", processId: 4321 }]);
    // It emits whether or not a test dependency observes the transition.
    const bare: ProjectActivityEventV1[] = [];
    const unobserved = hostProcessActivityHooks((event) => bare.push(event), {});
    unobserved.onHostProcessCreated(1);
    unobserved.onRuntimeSuccessorActivated("reused");
    expect(bare).toEqual([
      { kind: "host-process", disposition: "created", processId: 1 },
      { kind: "host-process", disposition: "reused" },
    ]);
  });

  it("emits host-process reused only for a reused successor disposition", () => {
    const events: ProjectActivityEventV1[] = [];
    const dispositions: Array<"none" | "created" | "reused" | "updated"> = [];
    const hooks = hostProcessActivityHooks((event) => events.push(event), {
      onRuntimeSuccessorActivated: (disposition) => dispositions.push(disposition),
    });
    hooks.onRuntimeSuccessorActivated("none");
    hooks.onRuntimeSuccessorActivated("created");
    hooks.onRuntimeSuccessorActivated("reused");
    // An in-place interpreted update also keeps the host process.
    hooks.onRuntimeSuccessorActivated("updated");
    expect(dispositions).toEqual(["none", "created", "reused", "updated"]);
    expect(events).toEqual([
      { kind: "host-process", disposition: "reused" },
      { kind: "host-process", disposition: "reused" },
    ]);
  });
});
