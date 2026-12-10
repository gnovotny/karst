// Test-only interposer around the production Worker. A synchronous wait stops inside the real
// OPFS operation; the page kills this Worker, without an exception or graceful engine shutdown.
// Module loading awaits the image imports; retain a start message arriving during those awaits.
const starts = [];
const retainStart = (event) => {
  starts.push(event);
  event.stopImmediatePropagation();
};
self.addEventListener("message", retainStart);
const query = new URL(import.meta.url).searchParams;
const stage = query.get("stage");
let armed = false;
const names = new WeakMap();
const create = FileSystemFileHandle.prototype.createSyncAccessHandle;
FileSystemFileHandle.prototype.createSyncAccessHandle = async function (...args) {
  const handle = await create.apply(this, args);
  names.set(handle, this.name);
  return handle;
};
const truncate = FileSystemSyncAccessHandle.prototype.truncate;
FileSystemSyncAccessHandle.prototype.truncate = function (...args) {
  const result = truncate.apply(this, args);
  if (armed && stage === `${names.get(this)}:truncate`) {
    self.postMessage({ kind: "checkpoint-cut", stage });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
  return result;
};
const base = `/host/image/${query.get("version")}`;
const { OpfsAhpFS } = await import(`${base}/node_modules/@electric-sql/pglite/dist/fs/opfs-ahp.js`);
const maybeCheckpoint = OpfsAhpFS.prototype.maybeCheckpointState;
OpfsAhpFS.prototype.maybeCheckpointState = async function (...args) {
  if (armed) this.lastCheckpoint = 0;
  return maybeCheckpoint.apply(this, args);
};
self.addEventListener("message", ({ data }) => {
  if (data?.kind === "arm-checkpoint") {
    armed = true;
    self.postMessage({ kind: "checkpoint-armed" });
  }
});
await import(`${base}/providers/pglite-worker.mjs`);
self.removeEventListener("message", retainStart);
for (const event of starts) self.onmessage(event);
