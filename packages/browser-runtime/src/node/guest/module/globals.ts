// Node exposes a handful of values as globals that aren't part of the web
// platform. CJS gets them as function-scope parameters via the harness in
// ./cjs.ts, ESM has no per-module wrapper so it sees them via globalThis.
// Both paths read from the same NODE_GLOBALS object so they stay in sync.

import internalModules from "../builtins";
import {
  setTimeoutWrap,
  setIntervalWrap,
  setImmediateWrap,
  clearTimeoutWrap,
  clearIntervalWrap,
  clearImmediateWrap,
} from "../builtins/timers";
import {
  holder as asyncContextHolder,
  bindFrame,
} from "../node-core/internal-binding/async_context_frame";

// queueMicrotask, made async-context-aware: a microtask scheduled while ALS is in
// use runs under the frame current at schedule time. Fast-path until ALS is ever
// used (holder.active) so we add no wrapper/allocation for code that never touches
// AsyncLocalStorage; once active we always bind — even a currently-undefined frame
// must be captured so a microtask scheduled outside any context doesn't inherit a
// later-active one.
const rawQueueMicrotask = globalThis.queueMicrotask.bind(globalThis);
function queueMicrotaskWrap(callback: () => void) {
  if (!asyncContextHolder.active) return rawQueueMicrotask(callback);
  return rawQueueMicrotask(bindFrame(callback, asyncContextHolder.frame));
}

const NODE_GLOBALS = {
  process: internalModules.process,
  Buffer: internalModules.buffer.Buffer,
  console: internalModules.console,
  global: globalThis,
  globalThis,
  setImmediate: setImmediateWrap,
  clearImmediate: clearImmediateWrap,
  queueMicrotask: queueMicrotaskWrap,
  setTimeout: setTimeoutWrap,
  clearTimeout: clearTimeoutWrap,
  setInterval: setIntervalWrap,
  clearInterval: clearIntervalWrap,
};

export type NodeGlobals = typeof NODE_GLOBALS;

// Install Node-only entries on globalThis for ESM (and any code that touches
// globalThis.X directly). The timer wrappers go here too so ESM Node code
// (and node-core sources that read globalThis.setInterval) gets the same
// ref-aware Timeout objects as CJS Node code. queueMicrotask is a web global but
// we override it with the context-aware wrapper so user microtasks propagate the
// async context.
let nodeOnly = [
  "process",
  "Buffer",
  "console",
  "global",
  "setImmediate",
  "clearImmediate",
  "queueMicrotask",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
] as const;
for (let k of nodeOnly) {
  (globalThis as any)[k] = NODE_GLOBALS[k];
}
