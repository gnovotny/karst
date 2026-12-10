/**
 * Run a graph of generator steps: each step starts once every
 * step it names in `after` passed. A step is `{ name, after, run, inProcess? }`; `run` resolves
 * with an exit status (0: passed). Steps run as soon as they are ready, side by side; an
 * `inProcess` step starts on a later turn of the event loop, after the processes that became ready
 * with it were started, since its work blocks the loop.
 *
 * Once a step fails, no further step starts. The result settles only after every started step
 * settled, so no step writes after it: `{ code }`, 0 when every step passed, else the status of the
 * first step that failed.
 */
const NOT_RUN = Symbol("not run");

export function runSteps(steps, { onError = () => {} } = {}) {
  const names = new Set(steps.map((step) => step.name));
  for (const step of steps) {
    const unknown = step.after.find((name) => !names.has(name));
    if (unknown !== undefined)
      throw new Error(`step ${step.name} runs after an unknown step ${unknown}`);
  }
  /** Step name to "running", "passed" or "failed". */
  const state = new Map();
  let running = 0;
  let failure;
  return new Promise((resolve) => {
    /** `code` undefined: the step did not run. */
    const settle = (step, code) => {
      running -= 1;
      state.set(step.name, code === 0 ? "passed" : code === undefined ? "not run" : "failed");
      if (code !== 0 && code !== undefined) failure ??= code;
      launch();
    };
    const launch = () => {
      if (failure === undefined) {
        for (const step of steps) {
          if (state.has(step.name) || !step.after.every((name) => state.get(name) === "passed"))
            continue;
          state.set(step.name, "running");
          running += 1;
          // A step deferred to a later turn does not start once another failed meanwhile.
          const started = step.inProcess
            ? new Promise((ready) => setImmediate(ready)).then(() =>
                failure === undefined ? step.run() : NOT_RUN,
              )
            : new Promise((ready) => ready(step.run()));
          started.then(
            (code) => (code === NOT_RUN ? settle(step, undefined) : settle(step, code)),
            (error) => {
              onError(step, error);
              settle(step, 1);
            },
          );
        }
      }
      if (running === 0) {
        if (failure === undefined && state.size < steps.length) failure = 1;
        resolve({ code: failure ?? 0 });
      }
    };
    launch();
  });
}
