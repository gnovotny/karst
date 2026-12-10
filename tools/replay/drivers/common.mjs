/** What both drivers share. */

/** Between two blocks of a call's text in `texts/<id>.txt`; not counted. */
export const BLOCK_SEPARATOR = "---- block ----";

/** `promise`, or a throw naming `what` once `ms` pass first. */
export function within(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, fail) => {
      timer = setTimeout(() => fail(new Error(`timed out after ${String(ms)} ms: ${what}`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
