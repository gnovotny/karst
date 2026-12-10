#!/usr/bin/env node
// Self-test for the lane worker count in vitest.shared.ts (auto-discovered by
// run-script-tests.mjs). Every lane sizes its pool with `laneWorkerCount` when its config loads;
// these cases pin the CPU share, the memory cap and the floor of one.
import assert from "node:assert/strict";

import {
  DEFAULT_CPU_SHARE,
  DEFAULT_WORKER_MEMORY,
  BROWSER_CPU_SHARE,
  BROWSER_WORKER_MEMORY,
  laneWorkerCount,
} from "../vitest.shared.ts";

const GiB = 2 ** 30;
const defaultLane = (cores, availableGiB) =>
  laneWorkerCount(cores, availableGiB * GiB, DEFAULT_CPU_SHARE, DEFAULT_WORKER_MEMORY);
const browserLane = (cores, availableGiB) =>
  laneWorkerCount(cores, availableGiB * GiB, BROWSER_CPU_SHARE, BROWSER_WORKER_MEMORY);

// 1 · With ample memory each lane gets its CPU share.
assert.equal(defaultLane(16, 64), 12);
assert.equal(browserLane(16, 64), 8);

// 2 · Short memory narrows every lane, not only the browser one.
assert.equal(defaultLane(16, 6), 6, "6 GiB / 1 GiB per worker");
assert.equal(browserLane(16, 20), 5, "20 GiB / 3.5 GiB per worker");

// 3 · Never below one worker, on a small host or with almost no memory.
assert.equal(defaultLane(16, 0.5), 1);
assert.equal(defaultLane(1, 64), 1);

console.log("vitest-workers.test.mjs: ok");
