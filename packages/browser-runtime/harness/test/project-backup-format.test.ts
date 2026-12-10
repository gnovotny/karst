// The project backup's pure parts: an `opfs-sahpool` file header read back to its logical path,
// as the pinned sqlite-wasm reads it (`getAssociatedPath`); a SQLite header's format markers; the
// manifest; the archive's entries and name; and what a read keeps out or marks over a fake
// storage. The OPFS reading itself runs in Chrome in `project-backup.test.ts`.
import { describe, expect, it } from "vitest";

import {
  BACKUP_MANIFEST,
  BACKUP_SCHEMA,
  backupArchiveName,
  backupEntries,
  backupManifest,
  readProjectBackup,
  sahPoolEntry,
  SAH_HEADER_BYTES,
  sqliteHeaderFormat,
} from "../../web/project-backup.js";

const OPEN_MAIN_DB = 0x100;
const OPEN_MAIN_JOURNAL = 0x800;
const OPEN_DELETEONCLOSE = 0x8;
const DIGEST_V2 = 0x80;

/** sqlite-wasm's `computeDigest` over the 516 path and flag bytes. */
function digest(corpus: Uint8Array, flags: number): [number, number] {
  if ((flags & DIGEST_V2) === 0) return [0, 0];
  let h1 = 3735928559;
  let h2 = 1103547991;
  for (const v of corpus) {
    h1 = Math.imul(h1 ^ v, 2654435761);
    h2 = Math.imul(h2 ^ v, 104729);
  }
  return [h1 >>> 0, h2 >>> 0];
}

/** A pool file's header as `setAssociatedPath` writes it. */
function header(path: string, flags: number, { corrupt = false } = {}): Uint8Array {
  const bytes = new Uint8Array(SAH_HEADER_BYTES);
  const view = new DataView(bytes.buffer);
  const written = new TextEncoder().encodeInto(path, bytes).written;
  bytes.fill(0, written, 512);
  const stored = path === "" ? flags : flags | (flags === 0 ? 0 : DIGEST_V2);
  view.setUint32(512, stored);
  const [h1, h2] = digest(bytes.subarray(0, 516), stored);
  view.setUint32(516, corrupt ? h1 ^ 1 : h1, true);
  view.setUint32(520, h2, true);
  return bytes;
}

describe("sahPoolEntry", () => {
  it("reads the logical path of a database and of its journal", () => {
    expect(sahPoolEntry(header("/workspace/.karst/history/history.sqlite", OPEN_MAIN_DB))).toEqual({
      kind: "file",
      path: "/workspace/.karst/history/history.sqlite",
    });
    expect(sahPoolEntry(header("/data.sqlite-journal", OPEN_MAIN_JOURNAL))).toEqual({
      kind: "file",
      path: "/data.sqlite-journal",
    });
  });

  it("skips a free slot and a file the pool drops at install", () => {
    expect(sahPoolEntry(header("", 0))).toEqual({ kind: "free" });
    expect(sahPoolEntry(header("/tmp-file", OPEN_MAIN_DB | OPEN_DELETEONCLOSE))).toEqual({
      kind: "free",
    });
  });

  it("marks a file whose digest fails, or whose header is short, unreadable", () => {
    expect(sahPoolEntry(header("/data.sqlite", OPEN_MAIN_DB, { corrupt: true }))).toEqual({
      kind: "unreadable",
      reason: "digest",
    });
    expect(sahPoolEntry(new Uint8Array(100))).toEqual({ kind: "unreadable", reason: "short" });
  });

  it("marks a logical path that would leave its folder in the archive unreadable", () => {
    expect(sahPoolEntry(header("/../escape", OPEN_MAIN_DB))).toEqual({
      kind: "unreadable",
      reason: "path",
    });
  });
});

describe("sqliteHeaderFormat", () => {
  it("reads user_version and application_id from a SQLite header", () => {
    const bytes = new Uint8Array(100);
    bytes.set(new TextEncoder().encode("SQLite format 3\0"));
    const view = new DataView(bytes.buffer);
    view.setInt32(60, 10);
    view.setInt32(68, 0x54524831);
    expect(sqliteHeaderFormat(bytes)).toEqual({ userVersion: 10, applicationId: 0x54524831 });
    expect(sqliteHeaderFormat(bytes.subarray(0, 99))).toBeUndefined();
    expect(sqliteHeaderFormat(new Uint8Array(100))).toBeUndefined();
  });
});

describe("backup manifest and archive", () => {
  const files = new Map<string, Uint8Array>([
    ["folders/secrets/.env", new TextEncoder().encode("KEY=value\n")],
    ["history/host-accepted-history-ab/workspace/.karst/history/history.sqlite", new Uint8Array(4)],
    ["project.json", new TextEncoder().encode("{}\n")],
  ]);

  it("lists every file with its size and digest, the formats, the exclusions and whether Secrets are in", () => {
    const manifest = backupManifest({
      createdAt: new Date(Date.UTC(2026, 10, 24, 15, 2, 11)),
      reason: "download",
      imageVersion: "a".repeat(64),
      sourceCommit: "b".repeat(40),
      starter: "melty-karts",
      files: [
        { path: "project.json", bytes: 3, sha256: "c".repeat(64) },
        { path: "folders/secrets/.env", bytes: 10, sha256: "d".repeat(64) },
      ],
      unreadable: [{ path: "unreadable/sqlite/karst-sqlite-ab/x", reason: "digest" }],
      registries: { sqlite: [["/workspace", { storeName: "karst-sqlite-ab" }]] },
      formats: { history: { userVersion: 10, applicationId: 0x54524831 } },
      excluded: ["folders/node-modules"],
      resetPending: false,
    });
    expect(manifest).toEqual({
      schema: BACKUP_SCHEMA,
      createdAt: "2026-11-24T15:02:11.000Z",
      reason: "download",
      imageVersion: "a".repeat(64),
      sourceCommit: "b".repeat(40),
      starter: "melty-karts",
      formats: { history: { userVersion: 10, applicationId: 0x54524831 } },
      registries: { sqlite: [["/workspace", { storeName: "karst-sqlite-ab" }]] },
      files: [
        { path: "folders/secrets/.env", bytes: 10, sha256: "d".repeat(64) },
        { path: "project.json", bytes: 3, sha256: "c".repeat(64) },
      ],
      unreadable: [{ path: "unreadable/sqlite/karst-sqlite-ab/x", reason: "digest" }],
      excluded: ["folders/node-modules"],
      secrets: true,
      resetPending: false,
    });
  });

  it("counts Secrets copied raw as Secrets in the backup", () => {
    const manifest = backupManifest({
      createdAt: new Date(0),
      reason: "download",
      imageVersion: "a".repeat(64),
      starter: null,
      files: [{ path: "unreadable/folders/secrets/data-1", bytes: 1, sha256: "e".repeat(64) }],
      unreadable: [{ path: "unreadable/folders/secrets/data-1", reason: "EIO: x" }],
      registries: {},
      formats: {},
      excluded: [],
      resetPending: true,
    });
    expect(manifest).toMatchObject({ secrets: true, resetPending: true });
  });

  it("puts the manifest first and the files in path order", () => {
    const manifest = { schema: BACKUP_SCHEMA } as Parameters<typeof backupEntries>[1];
    const entries = backupEntries(files, manifest);
    expect(Object.keys(entries)).toEqual([
      BACKUP_MANIFEST,
      "folders/secrets/.env",
      "history/host-accepted-history-ab/workspace/.karst/history/history.sqlite",
      "project.json",
    ]);
    expect(JSON.parse(new TextDecoder().decode(entries[BACKUP_MANIFEST]![0]))).toEqual(manifest);
  });

  it("names the archive by starter and UTC time", () => {
    const at = new Date(Date.UTC(2026, 10, 24, 15, 2, 11));
    expect(backupArchiveName("melty-karts", at)).toBe(
      "karst-backup-melty-karts-20261124T150211Z.zip",
    );
    expect(backupArchiveName(null, at)).toBe("karst-backup-20261124T150211Z.zip");
  });
});

/** A fake OPFS directory: files by name (bytes), directories by name. */
class Directory {
  readonly files = new Map<string, Uint8Array>();
  readonly directories = new Map<string, Directory>();
  kind = "directory" as const;

  dir(name: string): Directory {
    let directory = this.directories.get(name);
    if (directory === undefined) this.directories.set(name, (directory = new Directory()));
    return directory;
  }

  async getDirectoryHandle(name: string): Promise<Directory> {
    const directory = this.directories.get(name);
    if (directory === undefined) throw Object.assign(new Error(name), { name: "NotFoundError" });
    return directory;
  }

  async getFileHandle(name: string) {
    const bytes = this.files.get(name);
    if (bytes === undefined) throw Object.assign(new Error(name), { name: "NotFoundError" });
    return {
      kind: "file" as const,
      getFile: async () => new Blob([bytes as Uint8Array<ArrayBuffer>]),
    };
  }

  async *entries() {
    for (const [name, directory] of this.directories) yield [name, directory] as const;
    for (const name of this.files.keys()) yield [name, await this.getFileHandle(name)] as const;
  }
}

describe("reading a project for a backup", () => {
  const HISTORY = ".host-accepted-history-0123456789abcdef0123456789abcdef";
  const read = (root: Directory, folders: Record<string, unknown> = {}) => {
    root.dir(HISTORY);
    return readProjectBackup({
      held: {
        root,
        pools: [{ entry: HISTORY, lock: "h" }],
        sqlite: [],
        pglite: [],
        accounts: [],
        release: async () => {},
      } as never,
      indexedDB: { databases: async () => [] } as unknown as IDBFactory,
      backupFolders: async () => folders as never,
    });
  };
  const poolFile = (path: string, data: string) => {
    const bytes = new Uint8Array(SAH_HEADER_BYTES + data.length);
    bytes.set(header(path, OPEN_MAIN_DB));
    bytes.set(new TextEncoder().encode(data), SAH_HEADER_BYTES);
    return bytes;
  };

  it("keeps both of two pool files that claim one logical path, as unreadable", async () => {
    const root = new Directory();
    const opaque = root.dir(HISTORY).dir(".opaque");
    opaque.files.set("aaaa", poolFile("/history.sqlite", "one"));
    opaque.files.set("bbbb", poolFile("/history.sqlite", "two"));
    const { files, unreadable } = await read(root);
    const store = HISTORY.slice(1);
    expect([...files.keys()].sort()).toEqual([
      `unreadable/history/${store}/aaaa`,
      `unreadable/history/${store}/bbbb`,
    ]);
    expect(unreadable).toEqual([
      { path: `unreadable/history/${store}/aaaa`, reason: "duplicate path /history.sqlite" },
      { path: `unreadable/history/${store}/bbbb`, reason: "duplicate path /history.sqlite" },
    ]);
  });

  it("lists a folder it may not copy raw without its bytes, and notes an unfinished Reset", async () => {
    const root = new Directory();
    root.files.set(".host-karstbox-reset-pending", new Uint8Array());
    const { files, unreadable, resetPending } = await read(root, {
      pi: { withheld: true, error: "EIO: namespace.log line 2 is not JSON" },
      secrets: { raw: [["data-1", new Uint8Array([1])]], error: "EIO: x" },
    });
    expect([...files.keys()]).toEqual(["unreadable/folders/secrets/data-1"]);
    expect(unreadable).toEqual([
      {
        path: "folders/pi",
        reason:
          "EIO: namespace.log line 2 is not JSON (not copied: it holds files a backup leaves out)",
      },
      { path: "unreadable/folders/secrets/data-1", reason: "EIO: x" },
    ]);
    expect(resetPending).toBe(true);
    expect((await read(new Directory())).resetPending).toBe(false);
  });
});
