import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { describe, expect, it } from "vitest";

import {
  INSTALLED_MEASUREMENT_CHANNEL_NAME,
  publishInstalledMeasurement,
} from "../src/installed-measurement.js";

describe("package-private installed host measurement channel", () => {
  it("is lazy and owns the exact observation envelope", () => {
    let evaluated = 0;
    publishInstalledMeasurement(() => {
      evaluated += 1;
      return { kind: "unobserved" };
    });
    expect(evaluated).toBe(0);

    const events: unknown[] = [];
    const receive = (value: unknown): void => {
      events.push(value);
    };
    subscribe(INSTALLED_MEASUREMENT_CHANNEL_NAME, receive);
    try {
      publishInstalledMeasurement(() => {
        evaluated += 1;
        return {
          kind: "worker-disposition",
          releaseImageId: "release-image",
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
        kind: "worker-disposition",
        publisherProcessId: process.pid,
        releaseImageId: "release-image",
      },
    ]);
    expect((events[0] as { readonly observedAtNs: string }).observedAtNs).toMatch(/^\d+$/u);
  });
});
