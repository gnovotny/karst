import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

const requirePGlite = createRequire(
  new URL("../../../project-service/package.json", import.meta.url),
);
const worker = new URL("../../src/pglite-worker.js", import.meta.url).href;
const pglite = pathToFileURL(requirePGlite.resolve("@electric-sql/pglite")).href;
const opfs = pathToFileURL(requirePGlite.resolve("@electric-sql/pglite/opfs-ahp")).href;

it("finishes interrupted PGlite initialization and preserves committed data on reopen with the Worker's start settings", () => {
  // Real PGlite and its OPFS VFS, with sync access handles backed by temporary local files.
  // A subprocess isolates the browser globals and the engine's WASM lifetime.
  const run = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from 'node:assert/strict';
    import * as fs from 'node:fs';
    import {join} from 'node:path';
    import {tmpdir} from 'node:os';
    const {PGlite} = await import(${JSON.stringify(pglite)});
    const {OpfsAhpFS} = await import(${JSON.stringify(opfs)});
    globalThis.self = {};
    const {checkedOpfs, PGLITE_START_SETTINGS} = await import(${JSON.stringify(worker)});
    const root = fs.mkdtempSync(join(tmpdir(), 'karst-pglite-init-'));
    const handles = new Set();
    function directory(path) {
      return {
        async getDirectoryHandle(name, {create} = {}) {
          const child = join(path, name);
          if (create) fs.mkdirSync(child, {recursive: true});
          return directory(child);
        },
        async removeEntry(name) { fs.unlinkSync(join(path, name)); },
        async getFileHandle(name, {create} = {}) {
          const pathName = join(path, name);
          if (create) fs.closeSync(fs.openSync(pathName, 'a'));
          return { name, async createSyncAccessHandle() {
            const fd = fs.openSync(pathName, 'r+');
            const handle = {
              getSize: () => fs.fstatSync(fd).size,
              read(buffer, {at = 0} = {}) {
                const view = ArrayBuffer.isView(buffer) ? buffer : new Uint8Array(buffer);
                return fs.readSync(fd, view, 0, view.byteLength, at);
              },
              write: (buffer, {at = 0} = {}) => fs.writeSync(fd, buffer, 0, buffer.byteLength, at),
              truncate: length => fs.ftruncateSync(fd, length),
              flush: () => fs.fsyncSync(fd),
              close() { if (handles.delete(handle)) fs.closeSync(fd); },
            };
            handles.add(handle);
            return handle;
          }};
        },
      };
    }
    Object.defineProperty(navigator, 'storage', {value: {getDirectory: async () => directory(root)}});
    const CheckedOpfs = checkedOpfs(OpfsAhpFS);
    // Stop in the middle of copying initdb's files, before the root PG_VERSION exists.
    class Interrupted extends CheckedOpfs {
      writes = 0;
      writeFile(...args) {
        if (++this.writes === 40) throw new Error('simulated initialization interruption');
        return super.writeFile(...args);
      }
    }
    try {
      const interrupted = new PGlite({fs: new Interrupted('project')});
      await assert.rejects(interrupted.waitReady, /simulated initialization interruption/);
      for (const handle of handles) handle.close(); // Worker termination releases its handles.
      const recoveredFs = new CheckedOpfs('project');
      const recovered = new PGlite({fs: recoveredFs});
      await recovered.waitReady;
      await recovered.exec('create table retained (value text)');
      await recovered.query('insert into retained values ($1)', ['committed']);
      await recovered.close();
      // A store first opened with PGlite's defaults reopens with the Worker's start settings.
      const reopenedFs = new CheckedOpfs('project');
      const reopened = new PGlite({
        fs: reopenedFs,
        startParams: [...PGlite.defaultStartParams, ...PGLITE_START_SETTINGS],
      });
      assert.deepEqual((await reopened.query('show shared_buffers')).rows, [{shared_buffers: '16MB'}]);
      assert.deepEqual((await reopened.query('select value from retained')).rows, [{value: 'committed'}]);
      assert.equal(reopenedFs.state.pool.length, reopenedFs.maintainedPoolSize);
      await reopened.close();
    } finally {
      for (const handle of handles) handle.close();
      fs.rmSync(root, {recursive: true, force: true});
    }
  `,
    ],
    {
      encoding: "utf8",
      timeout: 30_000,
      cwd: fileURLToPath(new URL("../../../../", import.meta.url)),
    },
  );
  expect(run.status, run.stderr || run.error?.message).toBe(0);
});
