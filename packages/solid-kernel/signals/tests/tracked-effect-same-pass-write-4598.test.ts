// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/tracked-effect-same-pass-write-4598.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

import { afterEach, expect, it } from "vitest";
import {
  createEffect,
  createRoot,
  createSignal,
  createTrackedEffect,
  flush,
  onSettled
} from "../src/index.js";

afterEach(() => flush());

async function settle() {
  flush();
  await Promise.resolve();
  flush();
}

it("re-runs for a write another effect makes on its first run", async () => {
  const log: number[] = [];
  createRoot(() => {
    const [s, setS] = createSignal(0);
    createEffect(
      () => 1,
      () => {
        setS(1);
      }
    );
    createTrackedEffect(() => {
      log.push(s());
    });
  });
  await settle();
  expect(log).toEqual([0, 1]);
});

it("re-runs for a write the creator's onSettled makes", async () => {
  const log: number[] = [];
  createRoot(() => {
    const [s, setS] = createSignal(0);
    onSettled(() => {
      setS(1);
    });
    createTrackedEffect(() => {
      log.push(s());
    });
  });
  await settle();
  expect(log).toEqual([0, 1]);
});

it("does not re-run for writes that net to the committed value", async () => {
  const log: number[] = [];
  createRoot(() => {
    const [s, setS] = createSignal(0);
    createEffect(
      () => 1,
      () => {
        setS(1);
        setS(0);
      }
    );
    createTrackedEffect(() => {
      log.push(s());
    });
  });
  await settle();
  expect(log).toEqual([0]);
});
