// The service's Pi port run in the test's own isolate, where its spies and environment stubs reach
// Pi: the same operations the Pi Worker runs, called directly.
import {
  createPiModelRuntime,
  piModelsOver,
  runPiServiceOperation,
  type PiService,
} from "../../src/pi-service-operations.js";

export const inProcessPiService: PiService = Object.freeze({
  call: (operation, input, options = {}) => {
    const callbacks = options.callbacks ?? {};
    return runPiServiceOperation(operation, input, {
      signal: options.signal ?? new AbortController().signal,
      has: (name) => callbacks[name] !== undefined,
      callback: async (name, argument, signal) =>
        callbacks[name]!(argument as never, signal ?? new AbortController().signal),
    }) as never;
  },
  models: async (paths) => piModelsOver(await createPiModelRuntime(paths)),
} satisfies PiService);
