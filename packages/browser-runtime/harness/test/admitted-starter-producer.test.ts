import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

const version = "ab".repeat(32);
const historyPath = "/workspace/.karst/state/accepted-history/history.sqlite";

/** The history store's header values, read from its source so the worker's copy cannot fall behind. */
const store = await readFile(
  new URL("../../../authoring/src/accepted-project-history/sqlite-store.ts", import.meta.url),
  "utf8",
);
const storeHeader = (name: string) => {
  const match = new RegExp(`^const ${name} = (0x[0-9a-f]+|\\d+);$`, "mu").exec(store);
  if (match === null) throw new Error(`sqlite-store.ts declares no ${name}`);
  return Number(match[1]);
};

/** A history the service process closed: WAL mode (header bytes 18/19 = `journalByte`). */
function databaseBytes(journalByte = 2): Uint8Array {
  const bytes = new Uint8Array(100);
  bytes.set(new TextEncoder().encode("SQLite format 3\0"));
  bytes[18] = journalByte;
  bytes[19] = journalByte;
  const header = new DataView(bytes.buffer);
  header.setUint32(60, storeHeader("SQLITE_USER_VERSION"));
  header.setUint32(68, storeHeader("SQLITE_APPLICATION_ID"));
  return bytes;
}

async function transport(
  options: { files?: string[]; readFailure?: boolean; journalByte?: number } = {},
) {
  const source = await readFile(
    new URL("../../producer/admitted-starter-worker.js", import.meta.url),
    "utf8",
  );
  const importLine =
    /const initialize = \(\s*await import\(\s*`\/host\/image\/\$\{imageVersion\}\/node_modules\/@sqlite\.org\/sqlite-wasm\/dist\/index\.mjs`\s*\)\s*\)\.default;/gu;
  expect(source.match(importLine)).toHaveLength(1);
  const events: string[] = [];
  const posted: {
    value: { ok: boolean; error?: string; buffer?: ArrayBuffer };
    transfer: unknown[];
  }[] = [];
  const files = options.files ?? [historyPath];
  const bytes = databaseBytes(options.journalByte);
  const pool = {
    getFileNames: () => files,
    exportFile: () => new Uint8Array(bytes),
    OpfsSAHPoolDb: class {
      exec({ sql }: { sql: string }) {
        events.push(sql.startsWith("PRAGMA") ? sql : "read");
        if (options.readFailure && !sql.startsWith("PRAGMA")) throw new Error("read failed");
        return [];
      }
      close() {
        events.push("close");
      }
    },
    pauseVfs: () => {
      events.push("pause");
    },
  };
  const self = {
    onmessage: async (_event: unknown) => {},
    postMessage: (value: (typeof posted)[number]["value"], transfer: unknown[] = []) =>
      posted.push({ value, transfer }),
  };
  runInNewContext(source.replace(importLine, "const initialize = initializeFixture;"), {
    self,
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    DataView,
    ArrayBuffer,
    Uint8Array,
    AbortSignal,
    navigator: {
      locks: {
        request: async (_name: string, _options: unknown, operation: () => Promise<unknown>) => {
          events.push("lock");
          try {
            return await operation();
          } finally {
            events.push("unlock");
          }
        },
      },
    },
    initializeFixture: async () => ({
      installOpfsSAHPoolVfs: async () => {
        events.push("install");
        return pool;
      },
    }),
  });
  await self.onmessage({ data: { imageVersion: version } });
  expect(posted).toHaveLength(1);
  return { events, ...posted[0]! };
}

it("exports the history as the opening imports it, reading under exclusive locking, and pauses before unlock", async () => {
  const result = await transport();
  expect(result.value.ok).toBe(true);
  expect(result.events).toEqual([
    "lock",
    "install",
    "PRAGMA locking_mode=EXCLUSIVE",
    "read",
    "read",
    "close",
    "pause",
    "unlock",
  ]);
  // The WAL-mode file with header bytes 18/19 set to 1, exactly what `importDb` stores.
  expect(result.value.buffer).toEqual(databaseBytes(1).buffer);
  expect(result.transfer).toEqual([result.value.buffer]);
});

it("refuses a rollback-mode history without opening SQLite", async () => {
  const result = await transport({ journalByte: 1 });
  expect(result.value).toMatchObject({
    ok: false,
    error: expect.stringContaining("WAL-mode history"),
  });
  expect(result.events).toEqual(["lock", "install", "pause", "unlock"]);
});

it("refuses a WAL left beside the history without opening SQLite or changing files", async () => {
  const result = await transport({ files: [historyPath, `${historyPath}-wal`] });
  expect(result.value).toMatchObject({ ok: false, error: expect.stringContaining("sidecars") });
  expect(result.events).toEqual(["lock", "install", "pause", "unlock"]);
});

it("closes a failing read before pausing and unlocking", async () => {
  const result = await transport({ readFailure: true });
  expect(result.value).toMatchObject({ ok: false, error: expect.stringContaining("read failed") });
  expect(result.events).toEqual([
    "lock",
    "install",
    "PRAGMA locking_mode=EXCLUSIVE",
    "read",
    "close",
    "pause",
    "unlock",
  ]);
});
