/** The authoring mutation gate's counting: dependency changes run alone. */
import { describe, expect, test } from "vitest";

import { createMutationGateCounterV1 } from "../src/project-authoring-host.js";

describe("authoring mutation gate", () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

  test("a dependency change waits for an accepted delivery in flight; later mutations wait for the change", async () => {
    const gate = createMutationGateCounterV1();
    const order: string[] = [];
    let finish!: () => void;
    const delivery = gate.shared(async () => {
      order.push("delivery-start");
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      order.push("delivery-end");
    });
    await tick();
    const change = gate.exclusive(async () => {
      order.push("change");
    });
    const later = gate.shared(async () => {
      order.push("later");
    });
    await tick();
    expect(order).toEqual(["delivery-start"]);
    finish();
    await Promise.all([delivery, change, later]);
    expect(order).toEqual(["delivery-start", "delivery-end", "change", "later"]);
  });

  test("work a held mutation starts waits for a queued change like any other: the gate keeps no async context", async () => {
    // The browser runtime does not carry async context across await, so the
    // gate cannot tell this work from any other; work its holder awaits runs on ungated ports.
    const gate = createMutationGateCounterV1();
    const order: string[] = [];
    let resume!: () => void;
    let started!: Promise<void>;
    const outer = gate.shared(async () => {
      await new Promise<void>((resolve) => {
        resume = resolve;
      });
      started = gate.shared(async () => {
        order.push("started");
      });
      order.push("outer-end");
    });
    await tick();
    const change = gate.exclusive(async () => {
      order.push("change");
    });
    resume();
    // `started` is assigned when outer resumes, so outer settles first.
    await outer;
    await Promise.all([change, started]);
    expect(order).toEqual(["outer-end", "change", "started"]);
  });
});
