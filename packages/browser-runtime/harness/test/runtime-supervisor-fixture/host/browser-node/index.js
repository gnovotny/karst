// A stand-in for the image's browser-node build (`supervisor.test.ts`): every Worker stays
// starting until it is terminated, which is the case a stop during start has to end.
export const created = [];

export { createProcessHost } from "../../../../../src/node/host/process-host.js";
import { FakeNodeGuest } from "../../../../../test/fixtures/runtime.js";

export class NodeGuest extends FakeNodeGuest {
  constructor(workerUrl, cwd, options) {
    super(cwd, undefined, true);
    this.workerUrl = workerUrl;
    this.options = options;
    created.push(this);
  }
}

export class NodeVfs {
  disposed = false;
  mount(root, factory) {
    factory({ prefix: root, events: undefined });
  }
  dispose() {
    this.disposed = true;
  }
}

/** Every memory provider write, as `[root, path, bytes]`. */
export const writes = [];

export function createMemoryProvider({ name } = {}) {
  return {
    put(path, bytes) {
      writes.push([name, path, bytes]);
    },
  };
}
