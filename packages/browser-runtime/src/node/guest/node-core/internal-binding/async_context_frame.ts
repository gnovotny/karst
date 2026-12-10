// Backend for upstream `internal/async_context_frame.js`, which destructures
// `get/setContinuationPreservedEmbedderData` from `internalBinding('async_context_frame')`
// and uses them as `AsyncContextFrame.current()`/`.set()`.
//
// In real Node these map to `v8::Isolate::Get/SetContinuationPreservedEmbedderData`,
// which V8 auto-propagates across every await/.then/native-promise continuation.
// A browser Worker can't expose that, so here the "frame" is just a module-level
// holder slot: correct for synchronous scopes, and for timers (upstream
// internal/timers.js threads the frame itself). `queueMicrotask` and
// `process.nextTick` carry it too (module/globals.ts, builtins/process.ts). Native
// `await` and `.then` do not.
//
// `holder` is the single source of truth: the binding methods here and those
// patches share its storage.

export const holder: {
  /** the current AsyncContextFrame (a SafeMap of ALS-instance -> store), or undefined */
  frame: any;
  /**
   * Set true the first time a non-undefined frame is installed (first als.run/
   * enterWith). Until then no async context exists, so the microtask and nextTick patches
   * can skip all wrapping — zero overhead for code that never touches ALS.
   */
  active: boolean;
} = {
  frame: undefined,
  active: false,
};

// Run `fn` with `frame` installed as the current frame, restoring the prior
// frame afterward — the JS equivalent of `AsyncContextFrame.exchange` around a
// call. Used by the microtask/nextTick patches to bind a callback to the frame
// that was current when it was scheduled.
export function bindFrame<F extends (...args: any[]) => any>(fn: F, frame: any): F {
  return function (this: any, ...args: any[]) {
    const prev = holder.frame;
    holder.frame = frame;
    try {
      return fn.apply(this, args);
    } finally {
      holder.frame = prev;
    }
  } as F;
}

export default {
  getContinuationPreservedEmbedderData: () => holder.frame,
  setContinuationPreservedEmbedderData: (value: any) => {
    holder.frame = value;
    if (value !== undefined) holder.active = true;
  },
};
