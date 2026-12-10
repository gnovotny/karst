import { describe, expect, it } from "vitest";

import {
  browserAcceptedHistoryDatabaseFromPool,
  vfsFileHeadReader,
  type SqliteWasmFileApi,
} from "../src/browser-sqlite.js";
import type { SqliteValue } from "../src/index.js";

type Pool = Parameters<typeof browserAcceptedHistoryDatabaseFromPool>[0];

/** A pool whose statements record their lifecycle; each statement yields `rows` for its text. */
function recordingPool(
  rows: (sql: string, parameters: SqliteValue[]) => Record<string, SqliteValue>[],
) {
  const events: string[] = [];
  let next = 0;
  class Db {
    prepare(sql: string) {
      const id = next++;
      events.push(`prepare ${id} ${sql}`);
      let parameters: SqliteValue[] = [];
      let result: Record<string, SqliteValue>[] | undefined;
      let index = -1;
      return {
        bind(values: SqliteValue[]) {
          parameters = values;
        },
        step() {
          if (sql.startsWith("FAIL")) throw new Error(`step failed: ${sql}`);
          result ??= rows(sql, parameters);
          index += 1;
          return index < result.length;
        },
        get() {
          return { ...result![index]! };
        },
        reset(alsoClearBinds: boolean) {
          events.push(`reset ${id}`);
          result = undefined;
          index = -1;
          if (alsoClearBinds) parameters = [];
        },
        finalize() {
          events.push(`finalize ${id}`);
        },
      };
    }
    exec() {}
    changes() {
      return 1;
    }
    /** Only the open's locking pragma; the adapter reads the rowid through its statement cache. */
    selectValue(sql: string) {
      if (sql === "PRAGMA locking_mode=EXCLUSIVE") return "exclusive";
      throw new Error("the adapter reads the rowid through its statement cache");
    }
    close() {
      events.push("close");
    }
  }
  const pool: Pool = {
    vfsName: "statements-test",
    OpfsSAHPoolDb: Db as unknown as Pool["OpfsSAHPoolDb"],
    getFileNames: () => [],
    importDb: () => 0,
    pauseVfs: () => undefined,
    reserveMinimumCapacity: async (minimum: number) => minimum,
    unlink: () => false,
  };
  const database = browserAcceptedHistoryDatabaseFromPool(pool, () => undefined);
  return { connection: database.open("/h/history.sqlite", "readWrite"), events };
}

describe("browser accepted-history statement cache", () => {
  it("prepares each SQL text once and resets it with cleared bindings after every use", () => {
    const { connection, events } = recordingPool((_sql, parameters) =>
      parameters.length === 0 ? [{ value: "unbound" }] : [{ value: parameters[0]! }],
    );
    expect(connection.prepare("SELECT ?").get("a")).toEqual({ value: "a" });
    // A second wrapper over the same text reuses the prepared statement; no binding carries over.
    expect(connection.prepare("SELECT ?").get()).toEqual({ value: "unbound" });
    expect(connection.prepare("SELECT ?").all("b")).toEqual([{ value: "b" }]);
    expect(events).toEqual(["prepare 0 SELECT ?", "reset 0", "reset 0", "reset 0"]);
    connection.close();
    expect(events.slice(-2)).toEqual(["finalize 0", "close"]);
  });

  it("finalizes and drops a statement whose use fails, then prepares it again", () => {
    const { connection, events } = recordingPool(() => []);
    expect(() => connection.prepare("FAIL").get()).toThrow("step failed: FAIL");
    expect(() => connection.prepare("FAIL").run()).toThrow("step failed: FAIL");
    expect(events).toEqual(["prepare 0 FAIL", "finalize 0", "prepare 1 FAIL", "finalize 1"]);
    connection.close();
    expect(events.slice(-1)).toEqual(["close"]);
  });

  it("gives a re-entrant use of a text in use its own statement and keeps the cached one", () => {
    const rowid = "SELECT last_insert_rowid()";
    const { connection, events } = recordingPool(() => [{ "last_insert_rowid()": 7 }]);
    expect(connection.prepare(rowid).run()).toEqual({ changes: 1, lastInsertRowid: 7 });
    expect(events).toEqual([`prepare 0 ${rowid}`, `prepare 1 ${rowid}`, "finalize 1", "reset 0"]);
    expect(connection.prepare(rowid).get()).toEqual({ "last_insert_rowid()": 7 });
    expect(events.slice(4)).toEqual(["reset 0"]);
  });
});

/** sqlite-wasm's struct and memory API over a VFS with one file, enough for `vfsFileHeadReader`. */
function fakeVfs(fileBytes: Uint8Array, options: { readonly openRc?: number } = {}) {
  const heap = new Uint8Array(4096);
  let top = 8;
  const live = new Set<number>();
  const table = new Map<number, (...args: (number | bigint)[]) => number>();
  const structs = new Map<number, Record<string, unknown>>();
  const install = (pointer: number, fn: (...args: (number | bigint)[]) => number) => {
    table.set(pointer, fn);
    return pointer;
  };
  const calls: string[] = [];
  const io = {
    pointer: 900,
    $xRead: install(901, (_pFile, pDest, n, offset) => {
      calls.push(`xRead ${String(n)} @ ${typeof offset} ${String(offset)}`);
      const count = Math.min(Number(n), fileBytes.byteLength);
      heap.set(fileBytes.subarray(0, count), Number(pDest));
      return count < Number(n) ? 10 | (2 << 8) : 0;
    }),
    $xClose: install(902, (pFile) => {
      calls.push(`xClose ${String(pFile)}`);
      return 0;
    }),
  };
  structs.set(900, io);
  const vfs = {
    pointer: 800,
    $szOsFile: 16,
    $xOpen: install(801, (_pVfs, zName, pFile, flags) => {
      let end = Number(zName);
      while (heap[end] !== 0) end += 1;
      calls.push(
        `xOpen ${new TextDecoder().decode(heap.subarray(Number(zName), end))} ${String(flags)}`,
      );
      if (options.openRc !== undefined) return options.openRc;
      structs.set(Number(pFile), { pointer: Number(pFile), $pMethods: 900, dispose() {} });
      return 0;
    }),
  };
  structs.set(800, vfs);
  const Struct = function (this: unknown, pointer: number) {
    return structs.get(pointer)!;
  } as unknown as new (pointer: number) => never;
  const alloc = (size: number) => {
    const pointer = top;
    top += size + 8;
    live.add(pointer);
    return pointer;
  };
  const api = {
    capi: {
      sqlite3_vfs_find: (name: string) => (name === "pool" ? 800 : 0),
      sqlite3_vfs: Struct,
      sqlite3_io_methods: Struct,
      sqlite3_file: Struct,
    },
    wasm: {
      functionEntry: (pointer: number | bigint) => table.get(Number(pointer)),
      alloc,
      dealloc: (pointer: number | bigint) => {
        live.delete(Number(pointer));
      },
      allocCString: (text: string) => {
        const bytes = new TextEncoder().encode(text);
        const pointer = alloc(bytes.byteLength + 1);
        heap.set(bytes, pointer);
        heap[pointer + bytes.byteLength] = 0;
        return pointer;
      },
      heap8u: () => heap,
    },
  } as unknown as SqliteWasmFileApi;
  return { api, calls, live };
}

describe("browser SQLite file head reader", () => {
  it("reads only the requested head through the VFS, closes the file and frees its memory", () => {
    const file = Uint8Array.from({ length: 300 }, (_, index) => index % 251);
    const { api, calls, live } = fakeVfs(file);
    expect(vfsFileHeadReader(api, "pool")("/h/history.sqlite", 100)).toEqual(file.subarray(0, 100));
    expect(calls).toEqual([
      "xOpen /h/history.sqlite 1",
      "xRead 100 @ bigint 0",
      expect.stringMatching(/^xClose /u),
    ]);
    expect(live.size).toBe(0);
  });

  it("reports a file shorter than the head as undefined", () => {
    const { api, calls, live } = fakeVfs(Uint8Array.of(1, 2, 3));
    expect(vfsFileHeadReader(api, "pool")("/h/history.sqlite-wal", 100)).toBeUndefined();
    expect(calls.at(-1)).toMatch(/^xClose /u);
    expect(live.size).toBe(0);
  });

  it("refuses an open the VFS rejects without reading or leaking memory", () => {
    const { api, calls, live } = fakeVfs(Uint8Array.of(1), { openRc: 14 });
    expect(() => vfsFileHeadReader(api, "pool")("/h/history.sqlite", 100)).toThrow(
      "result code 14",
    );
    expect(calls).toEqual(["xOpen /h/history.sqlite 1"]);
    expect(live.size).toBe(0);
  });
});
