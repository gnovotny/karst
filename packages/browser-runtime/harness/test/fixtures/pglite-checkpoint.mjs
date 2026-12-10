// Actual PGlite + production worker, isolated in a process with file-backed OPFS handles.
// process.exit cuts the write without letting either the VFS or Worker close/checkpoint.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const requirePGlite = createRequire(new URL("../../../../project-service/package.json", import.meta.url));
const [mode, root, stage] = process.argv.slice(2);
const storeName = ".karst-pglite-" + "3".repeat(32);
let armed = mode === "recover";
function cut(name, operation) {
  if (armed && stage === `${name}:${operation}`) process.exit(73);
}
function missing() { return new DOMException("missing", "NotFoundError"); }
class SyncHandle {
  constructor(fd, name) { this.fd = fd; this.name = name; }
  getSize() { return fs.fstatSync(this.fd).size; }
  read(buffer, { at = 0 } = {}) {
    const view = ArrayBuffer.isView(buffer) ? buffer : new Uint8Array(buffer);
    return fs.readSync(this.fd, view, 0, view.byteLength, at);
  }
  write(buffer, { at = 0 } = {}) {
    const partial = armed && (stage === `${this.name}:partial-write` || stage === `${this.name}:short-write`);
    const bytes = fs.writeSync(this.fd, buffer, 0, partial ? Math.floor(buffer.byteLength / 2) : buffer.byteLength, at);
    if (partial && stage.endsWith(":partial-write")) process.exit(73);
    cut(this.name, "write");
    return bytes;
  }
  truncate(length) { fs.ftruncateSync(this.fd, length); cut(this.name, "truncate"); }
  flush() { fs.fsyncSync(this.fd); cut(this.name, "flush"); }
  close() { fs.closeSync(this.fd); }
}
function directory(path) {
  return {
    async getDirectoryHandle(name, { create } = {}) {
      const child = join(path, name);
      if (create) fs.mkdirSync(child, { recursive: true });
      if (!fs.existsSync(child)) throw missing();
      return directory(child);
    },
    async removeEntry(name) {
      cut(name, "before-remove");
      fs.unlinkSync(join(path, name));
      cut(name, "after-remove");
    },
    async *keys() { yield* fs.readdirSync(path); },
    async getFileHandle(name, { create } = {}) {
      const pathName = join(path, name);
      if (create) fs.closeSync(fs.openSync(pathName, "a"));
      if (!fs.existsSync(pathName)) throw missing();
      return { name, async getFile() { return new Blob([fs.readFileSync(pathName)]); }, async createSyncAccessHandle() {
        return new SyncHandle(fs.openSync(pathName, "r+"), name);
      } };
    },
  };
}
globalThis.self = { FileSystemSyncAccessHandle: SyncHandle };
Object.defineProperty(navigator, "storage", { value: { getDirectory: async () => directory(root) } });
Object.defineProperty(navigator, "locks", { value: { request: (_name, _options, run) => run({}) } });
// The same installed package the browser image contains, without assembling an image for Node.
const workerSource = fs.readFileSync(new URL("../../../src/pglite-worker.js", import.meta.url), "utf8")
  .replace(/^const PGLITE_ENTRY = [^;]*;/m, "const PGLITE_ENTRY = " + JSON.stringify(pathToFileURL(requirePGlite.resolve("@electric-sql/pglite")).href) + ";")
  .replace(/^const PGLITE_OPFS_ENTRY = [^;]*;/m, "const PGLITE_OPFS_ENTRY = " + JSON.stringify(pathToFileURL(requirePGlite.resolve("@electric-sql/pglite/opfs-ahp")).href) + ";");
const worker = await import("data:text/javascript;base64," + Buffer.from(workerSource).toString("base64"));
if (mode === "reopen" || mode === "refused" || mode === "recover" || mode === "short") {
  let receive;
  const port = { postMessage: message => receive(message), start() {}, close() {} };
  const reply = await new Promise(resolve => {
    receive = resolve;
    self.onmessage({ data: { kind: "start", mode: "open", storeName: "opfs-ahp://" + storeName,
      workerIdentity: "4".repeat(32) }, ports: [port] });
  });
  if (mode === "refused") {
    assert.equal(reply.kind, "startup-error");
    assert.equal(reply.storage, true);
    process.exit(0);
  }
  assert.equal(reply.kind, "ready", JSON.stringify(reply));
  if (mode === "short") {
    const { OpfsAhpFS } = await import(pathToFileURL(requirePGlite.resolve("@electric-sql/pglite/opfs-ahp")));
    OpfsAhpFS.prototype.maybeCheckpointState = function () { return this.checkpointState(); };
    armed = true;
    const failure = await new Promise(resolve => {
      receive = resolve;
      port.onmessage({ data: { id: 1, kind: "exec", sql: "select 1" } });
    });
    assert.equal(failure.kind, "storage-failed", JSON.stringify(failure));
    assert.match(failure.error.message, /write was incomplete/);
    assert.ok(fs.statSync(join(root, storeName, "state.checkpoint.json")).size > 0);
    process.exit(73);
  }
  const answer = await new Promise(resolve => {
    receive = resolve;
    port.onmessage({ data: { id: 1, kind: "query", sql: "select value from retained union all select value from journal_added", params: [] } });
  });
  assert.deepEqual(answer.value?.rows, [{ value: "committed" }, { value: "journal-committed" }], JSON.stringify(answer));
  process.exit(0);
}
const { PGlite } = await import(pathToFileURL(requirePGlite.resolve("@electric-sql/pglite")));
const { OpfsAhpFS } = await import(pathToFileURL(requirePGlite.resolve("@electric-sql/pglite/opfs-ahp")));
const vfs = new (worker.checkedOpfs(OpfsAhpFS))(storeName);
const db = new PGlite({ fs: vfs });
await db.waitReady;
if (mode === "seed") {
  await db.exec("create table retained(value text); insert into retained values ('committed')");
  await vfs.checkpointState();
  fs.copyFileSync(join(root, storeName, "state.txt"), join(root, "old-state.txt"));
  await db.exec("create table journal_added(value text); insert into journal_added values ('journal-committed')");
  // Keep the metadata journal uncheckpointed and simulate ordinary termination after acknowledgement.
  process.exit(0);
}
armed = true;
await vfs.checkpointState();
throw new Error("checkpoint cut was not reached");
