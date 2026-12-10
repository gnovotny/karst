// The Settings tab's Restart banner (R4) below the DOM: what waits for a restart, from the
// Configuration count and the last secrets save's need.
import { describe, expect, test } from "vitest";
import { NO_RESTART_NEEDS, restartBanner } from "../src/panel/restart-banner";

describe("restart banner", () => {
  test("nothing waits: no banner", () => {
    expect(restartBanner(NO_RESTART_NEEDS)).toBeNull();
  });

  test("configuration settings that wait are counted", () => {
    expect(restartBanner({ configuration: 1, secrets: null })).toBe(
      "1 configuration setting waits for a restart.",
    );
    expect(restartBanner({ configuration: 3, secrets: null })).toBe(
      "3 configuration settings wait for a restart.",
    );
  });

  test("a secrets change that needs a restart, and one the running app could not apply", () => {
    expect(restartBanner({ configuration: 0, secrets: "restart-required" })).toBe(
      "A secrets change waits for a restart.",
    );
    expect(restartBanner({ configuration: 0, secrets: "failed" })).toBe(
      "A secrets change the running app could not apply waits for a restart.",
    );
  });

  test("both wait: one sentence naming each", () => {
    expect(restartBanner({ configuration: 1, secrets: "failed" })).toBe(
      "1 configuration setting and a secrets change the running app could not apply wait for a restart.",
    );
    expect(restartBanner({ configuration: 2, secrets: "restart-required" })).toBe(
      "2 configuration settings and a secrets change wait for a restart.",
    );
  });
});
