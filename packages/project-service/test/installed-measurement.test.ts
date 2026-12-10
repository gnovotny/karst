import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { describe, expect, it } from "vitest";

import {
  INSTALLED_MEASUREMENT_CHANNEL_NAME,
  installedMeasurementStartNs,
  publishInstalledMeasurement,
} from "../src/installed-measurement.js";
import { createProjectReadinessV1 } from "../src/project-readiness.js";

describe("package-private installed measurement channel", () => {
  it("does not evaluate unobserved work and publishes exact observed identities", () => {
    let evaluated = 0;
    publishInstalledMeasurement(() => {
      evaluated += 1;
      return { kind: "unobserved" };
    });
    expect(evaluated).toBe(0);
    expect(installedMeasurementStartNs()).toBeUndefined();

    const events: unknown[] = [];
    const receive = (value: unknown): void => {
      events.push(value);
    };
    subscribe(INSTALLED_MEASUREMENT_CHANNEL_NAME, receive);
    try {
      expect(installedMeasurementStartNs()).toBeTypeOf("bigint");
      publishInstalledMeasurement(() => {
        evaluated += 1;
        return {
          kind: "edit-stage",
          phase: "gate",
          revision: 999,
          observedAtNs: "forged",
          publisherProcessId: -1,
        };
      });
    } finally {
      unsubscribe(INSTALLED_MEASUREMENT_CHANNEL_NAME, receive);
    }
    expect(evaluated).toBe(1);
    expect(events).toMatchObject([
      {
        revision: 1,
        kind: "edit-stage",
        publisherProcessId: process.pid,
        phase: "gate",
      },
    ]);
    expect((events[0] as { readonly observedAtNs: string }).observedAtNs).toMatch(/^\d+$/u);
  });

  it("publishes ready and held states at the readiness settlement boundary", async () => {
    const events: Record<string, unknown>[] = [];
    const receive = (value: unknown): void => {
      events.push(value as Record<string, unknown>);
    };
    subscribe(INSTALLED_MEASUREMENT_CHANNEL_NAME, receive);
    try {
      let now = 0;
      const { readiness, ready, held, add } = createProjectReadinessV1(() => ++now);
      const refusal = new Error("authoring recovery is held");

      add({ nativeRecoveryAttempts: 1, analysisPagesRead: 4 });
      ready("accepted-ready");
      held("authoring-ready", refusal);

      await expect(readiness.acceptedReady).resolves.toBeUndefined();
      await expect(readiness.authoringReady).rejects.toBe(refusal);
      expect(readiness.observe().milestones).toMatchObject({
        "accepted-ready": { state: "ready", completedAtMs: 2 },
        "authoring-ready": { state: "held", completedAtMs: 3 },
      });
      expect(events).toHaveLength(2);
      expect(events).toMatchObject([
        {
          revision: 1,
          kind: "project-readiness",
          milestone: "accepted-ready",
          state: "ready",
          publisherProcessId: process.pid,
        },
        {
          revision: 1,
          kind: "project-readiness",
          milestone: "authoring-ready",
          state: "held",
          publisherProcessId: process.pid,
        },
      ]);
      expect(events[0]?.readinessIdentity).toBe(events[1]?.readinessIdentity);
      expect(events[1]?.work).toMatchObject({ nativeRecoveryAttempts: 1, analysisPagesRead: 4 });
      // A held milestone carries its coded diagnostics; a ready one carries none.
      expect(events[0]).not.toHaveProperty("diagnostics");
      expect(events[1]?.diagnostics).toEqual(
        readiness.observe().milestones["authoring-ready"].diagnostics,
      );
      expect(events[0]?.observedAtNs).toMatch(/^\d+$/u);
      expect(events[1]?.observedAtNs).toMatch(/^\d+$/u);
      expect(BigInt(events[1]?.observedAtNs as string)).toBeGreaterThanOrEqual(
        BigInt(events[0]?.observedAtNs as string),
      );
    } finally {
      unsubscribe(INSTALLED_MEASUREMENT_CHANNEL_NAME, receive);
    }
  });
});
