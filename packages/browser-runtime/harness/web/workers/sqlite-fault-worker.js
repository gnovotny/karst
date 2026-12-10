// Test-only interposer around the production Worker: the next armed OPFS operation fails, as the
// browser fails it, underneath the Worker's own observer, which wraps whatever it finds. A fault names
// any call of an `operation`, or one `stage` of a VFS path (`sqlite-pool-stage.js`); `operation: "step"`
// instead makes the next `sqlite3_step` throw. The URL can make one `createSyncAccessHandle` of the
// install reject; every real refusal is reported as it happens.
import { poolStage } from "./sqlite-pool-stage.js";

// Module loading awaits the image import; retain a start message arriving during it.
const starts = [];
const retainStart = (event) => {
  starts.push(event);
  event.stopImmediatePropagation();
};
self.addEventListener("message", retainStart);
const query = new URL(import.meta.url).searchParams;
let fault;
const prototype = FileSystemSyncAccessHandle.prototype;
const read = prototype.read;
for (const operation of ["read", "write", "flush", "getSize", "truncate"]) {
  const original = prototype[operation];
  prototype[operation] = function (...args) {
    const stage = poolStage(this, operation, args, read);
    const hit = fault?.stage === undefined ? fault?.operation === operation : fault.stage === stage;
    if (!hit) return original.apply(this, args);
    const { name, short } = fault;
    fault = undefined;
    if (short) {
      return original.call(this, args[0].subarray(0, Math.floor(args[0].length / 2)), args[1]);
    }
    throw new DOMException(`injected ${stage} failure`, name);
  };
}
// SQLite's own step, which no OPFS observer sees: a trap, or a failure with no result code.
const withFaultingStep = ({ instance, module }) => ({
  module,
  instance: {
    exports: {
      ...instance.exports,
      // sqlite-wasm reads its arity from this function's length.
      sqlite3_step(statement) {
        if (fault?.operation !== "step") return instance.exports.sqlite3_step(statement);
        const { name } = fault;
        fault = undefined;
        throw name === "RuntimeError"
          ? new WebAssembly.RuntimeError("injected trap")
          : new Error("injected step failure");
      },
    },
  },
});
for (const name of ["instantiate", "instantiateStreaming"]) {
  const original = WebAssembly[name];
  WebAssembly[name] = async (...args) => withFaultingStep(await original.apply(WebAssembly, args));
}
let handleFault = query.get("rejectHandle");
let handlesBeforeFault = Number(query.get("rejectAfter") ?? 0);
const createSyncAccessHandle = FileSystemFileHandle.prototype.createSyncAccessHandle;
FileSystemFileHandle.prototype.createSyncAccessHandle = async function (...args) {
  // The VFS's own check that this browser's handles are synchronous is not a pool slot.
  const slot = !this.name.startsWith(".opfs-sahpool-sync-check-");
  if (slot && handleFault !== null && handlesBeforeFault-- <= 0) {
    const name = handleFault;
    handleFault = null;
    throw new DOMException("injected createSyncAccessHandle failure", name);
  }
  try {
    return await createSyncAccessHandle.apply(this, args);
  } catch (error) {
    self.postMessage({ kind: "handle-refused", name: error.name });
    throw error;
  }
};
self.addEventListener("message", ({ data }) => {
  if (data?.kind === "arm-fault") {
    fault = data.fault;
    self.postMessage({ kind: "fault-armed" });
  }
});
await import(`/host/image/${query.get("version")}/providers/sqlite-worker.mjs`);
self.removeEventListener("message", retainStart);
for (const event of starts) self.onmessage(event);
