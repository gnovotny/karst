// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/solid/test/public-boundary-exports.spec.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check
// @vitest-environment jsdom
// @new-seam: packages/solid-kernel/README.md

/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, test } from "vitest";
import {
  createRoot,
  flush,
  enableHydration,
  sharedConfig,
  createErrorBoundary,
  createLoadingBoundary
} from "../src/index.js";

enableHydration();

let hydrationData: Record<string, any>;

function startHydration(data: Record<string, any>) {
  hydrationData = data;
  sharedConfig.hydrating = true;
  (sharedConfig as any).has = (id: string) => id in hydrationData;
  (sharedConfig as any).load = (id: string) => hydrationData[id];
  (sharedConfig as any).gather = () => {};
  (sharedConfig as any).loadModuleAssets = () => undefined;
}

function stopHydration() {
  sharedConfig.hydrating = false;
  (sharedConfig as any).has = undefined;
  (sharedConfig as any).load = undefined;
  (sharedConfig as any).gather = undefined;
  (sharedConfig as any).loadModuleAssets = undefined;
}

afterEach(() => {
  stopHydration();
});

test("public createErrorBoundary uses hydration-aware serialized errors", () => {
  startHydration({ t0: new Error("server error") });

  let result: any;
  createRoot(
    () => {
      result = createErrorBoundary(
        () => "children content",
        (err: any) => `fallback: ${err().message}`
      );
    },
    { id: "t" }
  );

  flush();
  expect(result()).toBe("fallback: server error");
});

test("public createLoadingBoundary uses hydration-aware boundary wrapper", () => {
  (globalThis as any)._$HY = {
    modules: {},
    loading: {},
    r: {},
    events: [],
    completed: new WeakSet()
  };
  startHydration({});

  let result: any;
  createRoot(
    () => {
      result = createLoadingBoundary(
        () => "content",
        () => "loading..."
      );
    },
    { id: "t" }
  );

  flush();
  expect(typeof result).toBe("function");
  expect(result()).not.toBeUndefined();
  expect(result()).not.toBe("loading...");
});
