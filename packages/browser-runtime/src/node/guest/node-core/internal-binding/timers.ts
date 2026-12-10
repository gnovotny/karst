// JS implementation of node's `timers` internal binding. Upstream
// `internal/timers.js` + `lib/timers.js` do all the timer bookkeeping (the
// PriorityQueue of TimersList, the refed-timeout count in `timeoutInfo[0]`, the
// immediate queue and `immediateInfo` fields) and funnel into this binding at
// exactly the points libuv would be touched:
//
//   - scheduleTimer(msecs)  -> arm the (single) libuv timer handle
//   - getLibuvNow()         -> uv_now(loop) - timer_base
//   - toggleTimerRef(bool)  -> uv_ref/uv_unref the timer handle
//   - toggleImmediateRef()  -> uv_ref/uv_unref the immediate check handle
//   - setupTimers(cbs)      -> register the JS callbacks libuv invokes
//
// There is no libuv here, so we drive `processTimers`/`processImmediate`
// ourselves off the browser's macrotask queue, and we synthesize libuv's
// "keep the loop alive while a refed handle exists" by tapping the two handle
// ref states into the worker keepalive count. See src/node/guest/keepalive.ts.

import * as keepalive from "../../keepalive";
import { platformPrimordials } from "../../platform-primordials";

// Indexes into `immediateInfo`, matching Environment::ImmediateInfo::Fields
// (src/env.h): [kCount, kRefCount, kHasOutstanding]. Only the first two are read
// here; kHasOutstanding (index 2) is written by upstream internal/timers.js.
const kCount = 0;
const kRefCount = 1;

// Shared with internal/timers.js and lib/timers.js via `internalBinding`.
const immediateInfo = new Uint32Array(3);
const timeoutInfo = new Int32Array(1);

// Native timer primitives, captured before node's wrappers shadow the globals
// (this module loads via the first `internalBinding('timers')`, which happens
// while builtins/timers.ts is importing — before module/globals.ts overwrites the
// global setTimeout). Using the wrapped ones would recursively enroll our own
// scheduling into the keepalive count.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realClearTimeout = globalThis.clearTimeout.bind(globalThis);

// uv_now-equivalent: monotonic integer milliseconds relative to a fixed base.
const timerBase = performance.now();
function getLibuvNow(): number {
  return Math.trunc(performance.now() - timerBase);
}

let processTimersCb: ((now: number) => number) | undefined;
let processImmediateCb: (() => void) | undefined;

// --- keepalive: mirror the ref state of libuv's timer handle and immediate
// check handle. Node keeps the event loop alive while either is refed; here
// each contributes at most one to the worker keepalive count. ---

let timerHandleRefed = false;
function setTimerHandleRef(v: boolean) {
  if (v === timerHandleRefed) return;
  timerHandleRefed = v;
  if (v) keepalive.ref();
  else keepalive.unref();
}

let immediateHandleRefed = false;
function setImmediateHandleRef(v: boolean) {
  if (v === immediateHandleRefed) return;
  immediateHandleRefed = v;
  if (v) keepalive.ref();
  else keepalive.unref();
}

function reportUncaught(e: unknown) {
  // Surface like an uncaught exception in a callback without derailing the
  // driver, matching the existing worker convention.
  queueMicrotask(() => {
    throw e;
  });
}

// --- the loop. Node runs process.nextTick callbacks and then the microtask queue after *every*
// callback: between two timers, between two immediates, after the main module. A browser drains
// microtasks only when a task ends, so each callback gets a task of its own: the upstream drivers
// (processTimers/processImmediate, patched by node-patches/0004) stop after one callback when
// `betweenCallbacks` says so, and `turn` resumes them in the next task. One task source, ordered by
// node's phases: ticks queued from a microtask first, then the phase in progress, then timers
// and immediates alternately (timers -> check -> timers), as libuv's iterations do. ---

const { MessageChannel: RealMessageChannel } = platformPrimordials;

/** The nextTick queue, registered by builtins/process.ts. */
let ticks: { pending(): boolean; run(): void; scope<T>(fn: () => T): T } = {
  pending: () => false,
  run: () => {},
  scope: (fn) => fn(),
};

/** @internal */
export function registerTickQueue(queue: typeof ticks): void {
  ticks = queue;
}

/** After `exit` is emitted, nothing on the loop runs again (microtasks still do, as in node). */
let stopped = false;

/** A timers pass in progress, and the `now` it started with; node uses one for the whole pass. */
let timersPassNow: number | undefined;
/** An immediates pass in progress (upstream's outstanding queue). */
let immediatesPass = false;
/** The armed wakeup has fired: some timer list is due. */
let timersDue = false;
/** After a timers pass the check phase comes next, and after a check phase the timers. */
let checkNext = false;
/** Set by `betweenCallbacks`: the driver stopped early and must be resumed. */
let yielded = false;

let turnPosted = false;
let channel: MessageChannel | undefined;

/**
 * Run `turn` in a task of its own. It holds nothing: the work it runs is held by the timer and
 * immediate handle refs, and pending ticks by builtins/process.ts.
 */
export function postTurn(): void {
  if (turnPosted || stopped) return;
  turnPosted = true;
  if (!channel) {
    channel = new RealMessageChannel();
    channel.port1.onmessage = turn;
  }
  channel.port2.postMessage(null);
}

/** Handed to getTimerCallbacks as `runNextTicks`: ticks now, the microtasks in a fresh task. */
function betweenCallbacks(): boolean {
  ticks.run();
  yielded = true;
  return true;
}

function turn() {
  turnPosted = false;
  if (stopped) return;
  if (ticks.pending()) {
    ticks.run();
    postTurn();
    return;
  }
  // One callback scope: its ticks run when it ends, and a scope a callback opens inside it
  // does not run them early.
  ticks.scope(() => {
    if (
      immediatesPass ||
      (immediateInfo[kCount] > 0 && (checkNext || !timersDue) && timersPassNow === undefined)
    ) {
      runImmediates();
    } else if (timersPassNow !== undefined || timersDue) {
      runTimers();
    }
  });
  if (immediatesPass || timersPassNow !== undefined || timersDue || immediateInfo[kCount] > 0)
    postTurn();
}

// --- timer handle: a single re-armable browser timeout, mirroring the one
// uv_timer_t node schedules for the whole timer subsystem. It only marks timers
// due; `turn` runs them. ---

let scheduledTimer: ReturnType<typeof realSetTimeout> | undefined;

function wake() {
  scheduledTimer = undefined;
  timersDue = true;
  postTurn();
}

function scheduleTimer(msecs: number) {
  // Upstream calls this to bring the next wakeup sooner (insert) or to re-arm
  // it; either way replace the pending wakeup, like uv_timer_start on the same
  // handle. A pass in progress re-arms from its own result when it ends.
  if (timersPassNow !== undefined || stopped) return;
  if (scheduledTimer !== undefined) realClearTimeout(scheduledTimer);
  scheduledTimer = realSetTimeout(wake, msecs);
}

// Mirror Environment::RunTimers: call processTimers(now), then act on its
// return value: 0 = no timers remain, >0 = next expiry with refed timers
// still pending, <0 = next expiry but only unrefed timers remain.
function runTimers() {
  const cb = processTimersCb;
  if (cb === undefined) return;
  if (timersPassNow === undefined) {
    timersPassNow = getLibuvNow();
    timersDue = false;
    if (scheduledTimer !== undefined) realClearTimeout(scheduledTimer);
    scheduledTimer = undefined;
  }

  yielded = false;
  let expiry = 0;
  try {
    expiry = cb(timersPassNow);
  } catch (e) {
    // A throwing timer callback aborts the pass; the JS side has already removed
    // that timer, so the next turn resumes with the rest.
    reportUncaught(e);
    yielded = true;
  }
  if (yielded) return;

  timersPassNow = undefined;
  checkNext = true;
  if (expiry !== 0) {
    const duration = Math.abs(expiry) - getLibuvNow();
    scheduleTimer(duration > 0 ? duration : 1);
  }
  // Reconcile: refed timers keep the loop alive iff expiry > 0. Timers that
  // fired to completion decremented timeoutInfo[0] directly (no toggleTimerRef),
  // so this is where that drop is reflected into keepalive.
  setTimerHandleRef(expiry > 0);
}

function toggleTimerRef(ref: boolean) {
  setTimerHandleRef(ref);
}

// --- immediate check handle: every Immediate is born refed, so
// toggleImmediateRef(true) fires whenever the queue goes from "no refed
// immediate" to "has one", which is the cue to post a turn. ---

function runImmediates() {
  const cb = processImmediateCb;
  if (cb === undefined) return;
  immediatesPass = true;
  yielded = false;
  try {
    cb();
  } catch (e) {
    // processImmediate resumes the remaining items from its outstanding
    // queue on the next call; surface the error and keep going.
    reportUncaught(e);
    yielded = true;
  }
  if (yielded) return;
  immediatesPass = false;
  checkNext = false;
  // Immediates scheduled during the pass run in the next check phase. Reconcile
  // keepalive with whether a refed immediate remains (the fired ones
  // decremented immediateInfo[kRefCount] directly).
  setImmediateHandleRef(immediateInfo[kRefCount] > 0);
}

function toggleImmediateRef(ref: boolean) {
  setImmediateHandleRef(ref);
  if (ref) postTurn();
}

/** @internal `exit` was emitted: timers, immediates and ticks never run again in this run. */
export function stopLoop(): void {
  stopped = true;
  if (scheduledTimer !== undefined) realClearTimeout(scheduledTimer);
  scheduledTimer = undefined;
}

/** @internal A new run on this worker starts with a live loop. */
export function startLoop(): void {
  stopped = false;
  if (timersPassNow !== undefined || immediatesPass || timersDue || immediateInfo[kCount] > 0)
    postTurn();
}

// Registers the JS callbacks the "libuv" side invokes. Node's bootstrap calls
// this; the worker bypasses bootstrap, so builtins/timers.ts calls it explicitly
// with getTimerCallbacks(runNextTicks).
function setupTimers(processImmediate: () => void, processTimers: (now: number) => number) {
  processImmediateCb = processImmediate;
  processTimersCb = processTimers;
}

export { setupTimers, betweenCallbacks };

export default {
  immediateInfo,
  timeoutInfo,
  getLibuvNow,
  scheduleTimer,
  toggleTimerRef,
  toggleImmediateRef,
  setupTimers,
};
