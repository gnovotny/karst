// Test-only interposer around the production Worker. A synchronous wait stops inside one real OPFS
// operation, named as `sqlite-pool-stage.js` names it; the page kills this Worker, with no exception and
// no engine shutdown, so the files stay as a real crash leaves them. `position` is where in the call:
// `after` it landed (the default), `partial` with its first half written, or `before` it started.
// Armed by a message, or by the URL for a stage reached during the open, such as the WAL's creation.
import { poolStage } from "./sqlite-pool-stage.js";

// Module loading awaits the image import; retain a start message arriving during it.
const starts = [];
const retainStart = (event) => {
  starts.push(event);
  event.stopImmediatePropagation();
};
self.addEventListener("message", retainStart);
const query = new URL(import.meta.url).searchParams;
let armed = query.has("stage")
  ? {
      stage: query.get("stage"),
      skip: Number(query.get("skip") ?? 0),
      position: query.get("position") ?? "after",
    }
  : undefined;

function freeze(stage, position) {
  self.postMessage({ kind: "checkpoint-cut", stage, position });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

const prototype = FileSystemSyncAccessHandle.prototype;
const read = prototype.read;
for (const operation of ["write", "flush", "truncate"]) {
  const original = prototype[operation];
  prototype[operation] = function (...args) {
    const stage = poolStage(this, operation, args, read);
    if (armed?.stage !== stage || armed.skip-- > 0) return original.apply(this, args);
    const { position } = armed;
    if (position === "before") freeze(stage, position);
    if (position === "partial") {
      const [data, options] = args;
      const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      original.call(this, bytes.subarray(0, Math.floor(bytes.byteLength / 2)), options);
      freeze(stage, position);
    }
    const result = original.apply(this, args);
    freeze(stage, position);
    return result;
  };
}
self.addEventListener("message", ({ data }) => {
  if (data?.kind === "arm-cut") {
    armed = { skip: 0, position: "after", ...data.cut };
    self.postMessage({ kind: "cut-armed" });
  }
});
await import(`/host/image/${query.get("version")}/providers/sqlite-worker.mjs`);
self.removeEventListener("message", retainStart);
for (const event of starts) self.onmessage(event);
