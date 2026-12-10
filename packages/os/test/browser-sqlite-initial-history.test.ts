import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  browserRuntimeAuthorityManifest,
  parseBrowserRuntimeBootConfig,
} from "@karst/os/browser-profile";
import {
  initializeBrowserAcceptedHistoryDatabase,
  type LockedBrowserAcceptedHistoryDatabase,
} from "../src/browser-sqlite.js";
import type { AcceptedHistoryConnection } from "../src/index.js";
import { nodeBackedBrowserHistoryDatabase } from "../src/testing/index.js";

const FIXTURE_KEY = "__karstInitialHistorySqliteFixture";
const roots: string[] = [];
const opened: LockedBrowserAcceptedHistoryDatabase[] = [];

afterEach(async () => {
  for (const database of opened.splice(0)) await database.releaseWriter();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** The initializer loads the selected browser module and owns this pool. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "karst-initial-history-"));
  roots.push(root);
  const packageRoot = join(root, "node_modules/@sqlite.org/sqlite-wasm");
  mkdirSync(join(packageRoot, "dist"), { recursive: true });
  writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ version: "3.53.4" }));
  writeFileSync(join(packageRoot, "dist/sqlite3.wasm"), new Uint8Array([0]));
  const state = {
    files: new Map<string, Uint8Array>(),
    events: [] as string[],
    held: false,
    unavailable: false,
    importFailure: undefined as Error | undefined,
    quota: false,
    openable: false,
    /** What `PRAGMA locking_mode=EXCLUSIVE` and `PRAGMA journal_mode=WAL` answer. */
    lockingMode: "exclusive",
    journalMode: "wal",
    disabled: undefined as unknown,
    /** Requests queued behind a holder, as Chrome queues them: each retries at the release. */
    waiters: [] as (() => void)[],
  };
  vi.stubGlobal(FIXTURE_KEY, state);
  vi.stubGlobal("sqlite3ApiConfig", undefined);
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("self", {
    navigator: {
      storage: {},
      locks: {
        async request(
          _name: string,
          options: { ifAvailable?: boolean; signal?: AbortSignal },
          callback: (lock: object | null) => Promise<void>,
        ) {
          if (state.unavailable || (state.held && options.ifAvailable === true)) {
            await callback(null);
            return;
          }
          while (state.held) {
            await new Promise<void>((resolve, reject) => {
              state.waiters.push(resolve);
              options.signal?.addEventListener("abort", () => reject(options.signal!.reason), {
                once: true,
              });
            });
          }
          state.held = true;
          state.events.push("locked");
          try {
            await callback({});
          } finally {
            state.held = false;
            state.events.push("unlocked");
            for (const waiter of state.waiters.splice(0)) waiter();
          }
        },
      },
    },
  });
  // This stand-in exposes only the pinned API used before a SQLite open. Every open is a failure
  // unless `openable`, so a successful candidate import proves the initializer did not open it.
  // An openable connection answers only the locking and journal mode pragmas.
  writeFileSync(
    join(packageRoot, "dist/index.mjs"),
    `
const state = globalThis[${JSON.stringify(FIXTURE_KEY)}];
export default async function initialize() {
  const error = globalThis.sqlite3ApiConfig.error;
  state.disabled = globalThis.sqlite3ApiConfig.disable;
  delete globalThis.sqlite3ApiConfig;
  const pool = {
    vfsName: 'initial-history-pool',
    getFileNames() { return [...state.files.keys()]; },
    importDb(path, bytes) {
      state.events.push('import');
      if (state.quota) error(this.vfsName + ':', new DOMException('full', 'QuotaExceededError'));
      if (state.importFailure) throw state.importFailure;
      state.files.set(path, bytes.slice());
      return bytes.byteLength;
    },
    pauseVfs() { state.events.push('paused'); },
    async reserveMinimumCapacity() { return 8; },
    unlink(path) { state.events.push('unlink'); return state.files.delete(path); },
    OpfsSAHPoolDb: class {
      constructor(options) {
        if (!state.openable) { state.events.push('opened'); throw new Error('unexpected SQLite open'); }
        state.events.push('open:' + options.flags);
        const path = options.filename;
        return {
          exec(sql) { throw new Error('unexpected exec ' + sql); },
          prepare(sql) {
            if (sql !== 'PRAGMA journal_mode=WAL') throw new Error('unexpected statement ' + sql);
            let stepped = false;
            return {
              columnCount: 1,
              bind() {},
              step() { if (stepped) return false; stepped = true; state.events.push('wal'); return true; },
              get() {
                // A refused switch under exclusive locking keeps the rollback journal, zeroed.
                if (state.journalMode !== 'wal') state.files.set(path + '-journal', new Uint8Array(512));
                return { journal_mode: state.journalMode };
              },
              reset() { stepped = false; },
              finalize() {},
            };
          },
          changes() { return 0; },
          selectValue(sql) {
            if (sql !== 'PRAGMA locking_mode=EXCLUSIVE') throw new Error('unexpected value ' + sql);
            state.events.push('exclusive');
            return state.lockingMode;
          },
          close() { state.events.push('closed'); },
        };
      }
    },
  };
  return {
    config: { error },
    capi: {},
    wasm: {},
    async installOpfsSAHPoolVfs() { state.events.push('pool-installed'); return pool; },
  };
}
`,
  );
  const npm = Object.fromEntries(
    [
      "@tailwindcss/oxide-wasm32-wasi",
      "lightningcss-wasm",
      "esbuild-wasm",
      "@sqlite.org/sqlite-wasm",
    ].map((name) => [name, { version: "3.53.4", integrity: "sha512-YWJjZA==" }]),
  );
  const version = "a".repeat(64);
  const profile = parseBrowserRuntimeBootConfig(
    {
      version,
      pins: { npm },
      packs: [],
      authority: browserRuntimeAuthorityManifest({ readinessMs: 30_000, probeMs: 15_000 }, []),
    },
    join(root, "boot.json"),
    version,
  );
  const historyRoot = "/workspace/.karst/project-history";
  const databasePath = join(historyRoot, "history.sqlite");
  const initialize = async (
    initialHistory?: () => Promise<Uint8Array | undefined>,
    verifyInitialHistory?: (connection: AcceptedHistoryConnection) => void,
  ) => {
    const database = await initializeBrowserAcceptedHistoryDatabase(profile, historyRoot, {
      initialHistory,
      ...(verifyInitialHistory === undefined ? {} : { verifyInitialHistory }),
    });
    opened.push(database);
    return database;
  };
  return { state, initialize, databasePath };
}

/** A candidate the pinned importDb stores unchanged: header bytes 18/19 are already 1. */
function candidateBytes(): Uint8Array {
  const bytes = new Uint8Array(512);
  bytes.set([7, 11, 13]);
  bytes[18] = 1;
  bytes[19] = 1;
  return bytes;
}

describe("browser initial accepted history", () => {
  it("imports exact bytes under the writer lock, then switches them to WAL", async () => {
    const { state, initialize, databasePath } = fixture();
    state.openable = true;
    const bytes = candidateBytes();
    const candidate = vi.fn(async () => {
      expect(state.held).toBe(true);
      expect(state.events.at(-1)).toBe("pool-installed");
      state.events.push("candidate");
      return bytes;
    });
    const database = await initialize(candidate);
    expect(candidate).toHaveBeenCalledOnce();
    // No whole-file read-back: the precondition below makes the stored file equal the candidate.
    expect(state.events).toEqual([
      "locked",
      "pool-installed",
      "candidate",
      "import",
      "open:w",
      "exclusive",
      "wal",
      "closed",
    ]);
    expect(database.hasFiles()).toBe(true);
    expect(database.hasFile(databasePath)).toBe(true);
    expect(state.files.get(databasePath)).toEqual(bytes);
    expect(state.held).toBe(true);
    await database.releaseWriter();
    expect(state.events.slice(-2)).toEqual(["paused", "unlocked"]);
    expect(() => database.open(databasePath, "readWrite")).toThrow(
      expect.objectContaining({
        code: "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT",
        repair: {
          id: "report-system-fault",
          params: { component: "accepted-history", reason: "writer-lock-not-held" },
        },
      }),
    );
  });

  it.each(["main and WAL", "orphan WAL"])("never requests a candidate for %s", async (kind) => {
    const { state, initialize, databasePath } = fixture();
    if (kind === "main and WAL") state.files.set(databasePath, new Uint8Array([3, 5]));
    state.files.set(`${databasePath}-wal`, new Uint8Array([7, 11]));
    const original = new Map([...state.files].map(([path, bytes]) => [path, bytes.slice()]));
    const candidate = vi.fn(async () => {
      throw new Error("existing files must win");
    });
    const database = await initialize(candidate);
    expect(candidate).not.toHaveBeenCalled();
    expect(state.events).not.toContain("import");
    expect(state.events).not.toContain("opened");
    expect(state.files).toEqual(original);
    expect(database.hasFiles()).toBe(true);
    expect(database.hasFile(databasePath)).toBe(kind === "main and WAL");
  });

  it("starts sqlite-wasm with the proxy-Worker VFSes disabled and the pool VFS enabled", async () => {
    const { state, initialize } = fixture();
    await initialize();
    expect(state.disabled).toEqual({ vfs: { opfs: true, "opfs-vfs": true, "opfs-wl": true } });
  });

  it("opens every connection under exclusive locking, set before any read", async () => {
    const { state, initialize, databasePath } = fixture();
    state.openable = true;
    const database = await initialize();
    for (const mode of ["create", "readWrite", "readOnly", "readOnlyImmutable"] as const)
      database.open(databasePath, mode).close();
    expect(state.events.slice(2)).toEqual([
      ...["open:c", "open:w", "open:r", "open:r"].flatMap((open) => [open, "exclusive", "closed"]),
    ]);
  });

  it("refuses and closes a connection that does not take exclusive locking", async () => {
    const { state, initialize, databasePath } = fixture();
    state.openable = true;
    state.lockingMode = "normal";
    const database = await initialize();
    expect(() => database.open(databasePath, "readWrite")).toThrow(
      "browser accepted-history connection locking_mode is normal, not exclusive",
    );
    expect(state.events.slice(2)).toEqual(["open:w", "exclusive", "closed"]);
  });

  it("checks the imported history read-only and keeps it when the check passes", async () => {
    const { state, initialize, databasePath } = fixture();
    state.openable = true;
    const bytes = candidateBytes();
    const verify = vi.fn((connection: AcceptedHistoryConnection) => {
      expect(connection.close).toBeTypeOf("function");
    });
    const database = await initialize(async () => bytes, verify);
    expect(verify).toHaveBeenCalledOnce();
    // Checked as imported (rollback mode), then switched to WAL by one writer open.
    expect(state.events).toEqual([
      "locked",
      "pool-installed",
      "import",
      "open:r",
      "exclusive",
      "closed",
      "open:w",
      "exclusive",
      "wal",
      "closed",
    ]);
    expect(state.files.get(databasePath)).toEqual(bytes);
    expect(database.hasFile(databasePath)).toBe(true);
  });

  it("removes the imported history when the check refuses, so the next open checks again", async () => {
    const { state, initialize } = fixture();
    state.openable = true;
    const refusal = new Error("other lineage");
    const verify = vi.fn(() => {
      throw refusal;
    });
    await expect(initialize(async () => candidateBytes(), verify)).rejects.toBe(refusal);
    expect(state.events.slice(2)).toEqual([
      "import",
      "open:r",
      "exclusive",
      "closed",
      "unlink",
      "unlink",
      "unlink",
      "paused",
      "unlocked",
    ]);
    expect(state.files.size).toBe(0);
    const candidate = vi.fn(async () => candidateBytes());
    await expect(initialize(candidate, verify)).rejects.toBe(refusal);
    expect(candidate).toHaveBeenCalledOnce();
  });

  it("removes the imported history and its journal when it does not switch to WAL, so the next open imports again", async () => {
    const { state, initialize, databasePath } = fixture();
    state.openable = true;
    state.journalMode = "delete";
    await expect(initialize(async () => candidateBytes())).rejects.toThrow(
      "browser accepted-history import did not switch to WAL",
    );
    expect(state.events.slice(-7)).toEqual([
      "wal",
      "closed",
      "unlink",
      "unlink",
      "unlink",
      "paused",
      "unlocked",
    ]);
    expect(state.files.size).toBe(0);
    state.journalMode = "wal";
    const candidate = vi.fn(async () => candidateBytes());
    await initialize(candidate);
    expect(candidate).toHaveBeenCalledOnce();
    expect([...state.files.keys()]).toEqual([databasePath]);
  });

  it("does not check when nothing was imported", async () => {
    const { initialize } = fixture();
    const verify = vi.fn();
    await initialize(async () => undefined, verify);
    expect(verify).not.toHaveBeenCalled();
  });

  it("leaves an empty pool available when the candidate declines", async () => {
    const { state, initialize } = fixture();
    const candidate = vi.fn(async () => undefined);
    const database = await initialize(candidate);
    expect(candidate).toHaveBeenCalledOnce();
    expect(database.hasFiles()).toBe(false);
    expect(state.events).not.toContain("import");
    expect(state.events).not.toContain("opened");
  });

  it("propagates a candidate failure without opening and pauses before unlocking", async () => {
    const { state, initialize } = fixture();
    const error = new Error("candidate unavailable");
    await expect(
      initialize(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(state.events.slice(-2)).toEqual(["paused", "unlocked"]);
    expect(state.events).not.toContain("import");
    expect(state.events).not.toContain("opened");
    expect(state.files.size).toBe(0);
    expect(state.held).toBe(false);
  });

  it("propagates an import failure without fallback and pauses before unlocking", async () => {
    const { state, initialize } = fixture();
    const error = new Error("SQLite import failed");
    state.importFailure = error;
    await expect(initialize(async () => candidateBytes())).rejects.toBe(error);
    expect(state.events.slice(-3)).toEqual(["import", "paused", "unlocked"]);
    expect(state.events).not.toContain("opened");
    expect(state.files.size).toBe(0);
  });

  it.each([
    ["a WAL-mode header", 2, 2],
    ["a changed read version", 1, 2],
  ] as const)(
    "refuses %s that the import would rewrite, before writing anything",
    async (_label, write, read) => {
      const { state, initialize } = fixture();
      const bytes = candidateBytes();
      bytes[18] = write;
      bytes[19] = read;
      await expect(initialize(async () => bytes)).rejects.toThrow(
        "import would change database bytes",
      );
      expect(state.files.size).toBe(0);
      expect(state.events).toEqual(["locked", "pool-installed", "paused", "unlocked"]);
      expect(state.events).not.toContain("import");
      expect(state.events).not.toContain("opened");
    },
  );

  it("refuses a candidate too short to carry the header bytes", async () => {
    const { state, initialize } = fixture();
    await expect(initialize(async () => new Uint8Array([7, 11]))).rejects.toThrow(
      "import would change database bytes",
    );
    expect(state.files.size).toBe(0);
    expect(state.events).not.toContain("import");
  });

  it("retains typed quota repair for import failure and pauses before unlocking", async () => {
    const { state, initialize } = fixture();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.quota = true;
    state.importFailure = new Error("SQLite I/O error");
    await expect(initialize(async () => candidateBytes())).rejects.toMatchObject({
      code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
      fault: "user",
      repair: { id: "free-browser-storage", params: { component: "accepted-history" } },
      cause: state.importFailure,
    });
    expect(state.events.slice(-3)).toEqual(["import", "paused", "unlocked"]);
    expect(state.events).not.toContain("opened");
  });

  it("classifies a direct import quota exception without a VFS error report", async () => {
    const { state, initialize } = fixture();
    const logger = vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.importFailure = new DOMException("full", "QuotaExceededError");
    await expect(initialize(async () => candidateBytes())).rejects.toMatchObject({
      code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
      fault: "user",
      repair: { id: "free-browser-storage", params: { component: "accepted-history" } },
      cause: state.importFailure,
    });
    expect(logger).not.toHaveBeenCalled();
    expect(state.events.slice(-3)).toEqual(["import", "paused", "unlocked"]);
    expect(state.events).not.toContain("opened");
    expect(state.files.size).toBe(0);
  });

  it("waits for a writer lock another holder releases, then opens", async () => {
    const { state, initialize } = fixture();
    state.held = true;
    const opening = initialize(async () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state.events).toEqual([]);
    state.held = false;
    for (const waiter of state.waiters.splice(0)) waiter();
    const database = await opening;
    expect(state.events.slice(0, 2)).toEqual(["locked", "pool-installed"]);
    expect(database.hasFiles()).toBe(false);
  });

  it("refuses writer-already-open when its bounded wait for the writer lock times out", async () => {
    const { state, initialize } = fixture();
    const timeout = new AbortController();
    const bound = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    state.held = true;
    const candidate = vi.fn(async () => new Uint8Array([7]));
    const opening = initialize(candidate);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(bound).toHaveBeenCalledWith(6_000);
    timeout.abort(new DOMException("signal timed out", "TimeoutError"));
    await expect(opening).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT",
      repair: { params: { component: "accepted-history", reason: "writer-already-open" } },
    });
    expect(candidate).not.toHaveBeenCalled();
    expect(state.events).toEqual([]);
  });

  it("does not request a candidate when the writer lock is unavailable", async () => {
    const { state, initialize } = fixture();
    state.unavailable = true;
    const candidate = vi.fn(async () => new Uint8Array([7]));
    await expect(initialize(candidate)).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT",
    });
    expect(candidate).not.toHaveBeenCalled();
    expect(state.events).toEqual([]);
  });
});

// The import over SQLite itself: `nodeBackedBrowserHistoryDatabase` runs the same import on
// `node:sqlite` files, with an `importDb` that sets header bytes 18/19 to 1 as the pinned one does.
describe("browser initial accepted history on SQLite", () => {
  it("leaves the rollback-mode seed a WAL-mode file with no WAL beside it", () => {
    const root = mkdtempSync(join(tmpdir(), "karst-initial-history-sqlite-"));
    roots.push(root);
    const seedPath = join(root, "seed.sqlite");
    const seed = new DatabaseSync(seedPath);
    seed.exec(
      "PRAGMA journal_mode=DELETE; CREATE TABLE seeded (x TEXT); INSERT INTO seeded VALUES ('seed')",
    );
    seed.close();
    const bytes = Uint8Array.from(readFileSync(seedPath));
    expect([...bytes.subarray(18, 20)]).toEqual([1, 1]);

    const browser = nodeBackedBrowserHistoryDatabase();
    const path = join(root, "history.sqlite");
    const checked: unknown[] = [];
    browser.importInitialHistory(path, bytes, (connection) =>
      checked.push(connection.prepare("SELECT x FROM seeded").get()),
    );
    expect(checked).toEqual([{ x: "seed" }]);
    expect([...readFileSync(path).subarray(18, 20)]).toEqual([2, 2]);
    expect(browser.database.hasFile(`${path}-wal`)).toBe(false);
    expect(existsSync(`${path}-journal`)).toBe(false);
    const connection = browser.database.open(path, "readOnly");
    expect(connection.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(connection.prepare("SELECT x FROM seeded").get()).toEqual({ x: "seed" });
    // The pool's locks refuse an exclusive connection's peer; the stand-in refuses it at open.
    expect(() => browser.database.open(path, "readWrite")).toThrow("SQLITE_BUSY");
    connection.close();
    browser.database.open(path, "readWrite").close();
  });
});
