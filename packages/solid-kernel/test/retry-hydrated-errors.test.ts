// @vitest-environment jsdom
// Karst fork: `retryHydratedErrors` (README "Recorded change set"). A boundary whose content ran
// clean here keeps the server's fallback behind a held error (#4273), and no node a landed patch
// re-runs reaches that hold. This releases each such hold once; afterwards it is ordinary content.
import { afterEach, describe, expect, test } from "vitest";
import { createRoot, flush, setCaughtErrorHook } from "@solidjs/signals";
import {
  createErrorBoundary,
  createMemo,
  createRenderEffect,
  createSignal,
  enableHydration,
  retryHydratedErrors,
  sharedConfig,
} from "../solid/src/client/hydration.js";

enableHydration();

function startHydration(records: Record<string, unknown>): void {
  sharedConfig.hydrating = true;
  (sharedConfig as any).has = (id: string) => id in records;
  (sharedConfig as any).load = (id: string) => records[id];
  (sharedConfig as any).gather = () => {};
}

function stopHydration(): void {
  sharedConfig.hydrating = false;
  (sharedConfig as any).has = undefined;
  (sharedConfig as any).load = undefined;
  (sharedConfig as any).gather = undefined;
}

describe("retryHydratedErrors", () => {
  afterEach(() => {
    stopHydration();
    setCaughtErrorHook(null);
  });

  // Karst fork: the caught-error hook's `held` flag (README "Recorded change set", caught-error
  // row). The hold re-throws the server's error from a render effect; a hook that treats every
  // catch as a client fault would blame that effect's owner for an error the client never threw.
  test("tells the caught-error hook the hold is the server's error, and a client error is not", () => {
    const told: { error: unknown; held: boolean }[] = [];
    setCaughtErrorHook((_boundary, error, _thrower, held) => {
      told.push({ error, held });
    });
    const server = new Error("server error");
    startHydration({ t0: server });
    const [fails, setFails] = createSignal(false);
    const client = new Error("client error");
    createRoot(
      () => {
        const read = createErrorBoundary(
          () => {
            if (fails()) throw client;
            return "children content";
          },
          (err: any) => `fallback: ${err().message}`,
        );
        createRenderEffect(read, () => {});
      },
      { id: "t" },
    );
    flush();
    stopHydration();
    expect(told.length).toBeGreaterThan(0);
    expect(told.every((row) => row.error === server && row.held)).toBe(true);

    told.length = 0;
    retryHydratedErrors();
    flush();
    setFails(true);
    flush();
    expect(told.length).toBeGreaterThan(0);
    expect(told.every((row) => row.error === client && !row.held)).toBe(true);
  });

  // Karst fork: a node under a hydrated boundary that adopts the server's serialized rejection
  // re-throws the server's error, settled when read or landing later; the client threw nothing.
  test.each(["settled", "streamed"] as const)(
    "tells the caught-error hook a %s serialized rejection a node re-throws is the server's error",
    async (arrival) => {
      const told: { error: unknown; held: boolean }[] = [];
      setCaughtErrorHook((_boundary, error, _thrower, held) => {
        told.push({ error, held });
      });
      const server = new Error("Internal Server Error");
      let reject!: (error: unknown) => void;
      const record = new Promise((_resolve, rejectRecord) => {
        reject = rejectRecord;
      });
      record.catch(() => {});
      if (arrival === "settled") {
        reject(server);
        Object.assign(record, { s: 2, v: server });
      }
      // `t0` is the boundary's serialized error, `t000` the memo's record under its content.
      startHydration({ t0: server, t000: record });
      createRoot(
        () => {
          const read = createErrorBoundary(
            () => {
              const value = createMemo(() => "client value");
              return value();
            },
            (err: any) => `fallback: ${err().message}`,
          );
          createRenderEffect(read, () => {});
        },
        { id: "t" },
      );
      flush();
      if (arrival === "streamed") {
        reject(server);
        await record.catch(() => {});
        flush();
      }
      stopHydration();
      expect(told.length).toBeGreaterThan(0);
      expect(told.every((row) => row.error === server && row.held)).toBe(true);
    },
  );

  test("leaves content that failed here to heal as client content", () => {
    startHydration({ t0: new Error("server error") });
    const [fails, setFails] = createSignal(true);
    let runs = 0;
    let shown: unknown;
    createRoot(
      () => {
        const read = createErrorBoundary(
          () => {
            runs++;
            if (fails()) throw new Error("client error");
            return "children content";
          },
          (err: any) => `fallback: ${err().message}`,
        );
        createRenderEffect(read, (value) => {
          shown = value;
        });
      },
      { id: "t" },
    );
    flush();
    stopHydration();
    expect(shown).toBe("fallback: client error");
    expect(runs).toBe(1);

    retryHydratedErrors();
    flush();
    expect(runs).toBe(1);

    setFails(false);
    flush();
    expect(runs).toBe(2);
    expect(shown).toBe("children content");
  });

  test("releases a held fallback once, after its fallback re-ran", () => {
    startHydration({ t0: new Error("server error") });
    const [lang, setLang] = createSignal("en");
    const [fails, setFails] = createSignal(false);
    let runs = 0;
    let shown: unknown;
    createRoot(
      () => {
        const read = createErrorBoundary(
          () => {
            runs++;
            if (fails()) throw new Error("client error");
            return "children content";
          },
          () => `fallback ${lang()}`,
        );
        createRenderEffect(read, (value) => {
          shown = value;
        });
      },
      { id: "t" },
    );
    flush();
    stopHydration();
    expect(shown).toBe("fallback en");
    expect(runs).toBe(1);
    setLang("de");
    flush();
    expect(shown).toBe("fallback de");
    expect(runs).toBe(1);

    retryHydratedErrors();
    flush();
    expect(runs).toBe(1);
    expect(shown).toBe("children content");

    setFails(true);
    flush();
    expect(shown).toBe("fallback de");
    const failedRuns = runs;
    retryHydratedErrors();
    flush();
    expect(runs).toBe(failedRuns);
  });
});
