// Download backup in Chrome with no service process: a project seeded into real OPFS (a history pool
// at format 14 whose acknowledged commit stays in its WAL, a SQLite store in WAL with an
// uncheckpointed commit, folder files written through the folder Worker, the project record, the
// SQLite registry's record) is read by the page's own backup builder after the seeding Worker is
// terminated. Each SQLite file in the archive equals the pool's own `exportFile` bytes, each folder
// file its `readFile`, the manifest names the history's format and holds the registry record as its
// JSON, and SQLite opens the archived files as they were: each database with its WAL commit. Reset
// of the same project then deletes it.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  KARSTBOX_PI_AGENT_SUBDIRECTORY as PI_AGENT,
  KARSTBOX_PROJECT_RECORD,
} from "@karst/os/browser-storage";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  encodeAtomicEnvelope,
  type AtomicEnvelopeCodec,
} from "../../../project-service/src/atomic-store.js";
import { headerTable } from "../../src/headers.js";
import { openHarness, type Harness } from "../src/harness.js";

const HISTORY = "host-accepted-history-0123456789abcdef0123456789abcdef";
const STORE = "karst-sqlite-fedcba9876543210fedcba9876543210";
const RECORD = '{"schema":"karst.karstbox-project.v1","starter":"empty"}\n';
const RECORD_FILE = KARSTBOX_PROJECT_RECORD;
const FOLDERS = {
  pi: {
    [`${PI_AGENT}/auth.json`]: '{"token":"kept out"}',
    [`${PI_AGENT}/karst-keys.json`]: '[{"key":"kept out"}]',
    [`${PI_AGENT}/settings.json`]: '{"theme":"dark"}',
  },
  outcomes: { "agent/one.json": '{"outcome":1}' },
  secrets: { ".env": "PUBLIC_SITE=Demo\n" },
};

const REGISTRY = "karst_browser_sqlite_registry_v1";
const REGISTRY_KEY = "project:/workspace";
/** A damaged record: a value that is not bytes, which the backup keeps as it is. */
const DAMAGED_KEY = "project:/damaged";
const DAMAGED = { damaged: true };
/** The SQLite registry's record format (`browser-sqlite-infrastructure.ts`): one JSON line. */
const REGISTRY_CODEC: AtomicEnvelopeCodec<Record<string, unknown>> = {
  format: 1,
  kind: "browser-project-sqlite-registry",
  maxBytes: 4_000,
  own: (value) => value as Record<string, unknown>,
};
const REGISTRY_RECORD = new TextDecoder().decode(
  encodeAtomicEnvelope(
    {
      revision: 1,
      projectRoot: ".",
      projectInstanceId: "local-app:0123456789abcdef0123456789abcdef",
      storeName: STORE,
      retained: true,
    },
    REGISTRY_CODEC,
  ),
);

const fromBase64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "base64"));
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Runs `query` on `files` (name to bytes) written to a fresh directory, opened as `database`. */
function queryFiles(files: Record<string, Uint8Array>, database: string, query: string): unknown[] {
  const directory = mkdtempSync(join(tmpdir(), "karst-backup-"));
  try {
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(directory, name), bytes);
    const db = new DatabaseSync(join(directory, database));
    try {
      return db.prepare(query).all();
    } finally {
      db.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("project backup in Chrome", () => {
  let harness: Harness;
  let version = "";
  /** The seeded pools' own exported bytes, by archive path (base64). */
  let exported: Record<string, string> = {};
  const page = (call: string, args: unknown) =>
    harness.page.evaluate(
      `import('/host/backup-page.js').then((page) => page.${call}(${JSON.stringify(args)}))`,
    );

  beforeAll(async () => {
    harness = await openHarness({
      image: true,
      originMode: "separate",
      embedding: false,
      expected: (origins) => headerTable(origins, {}, "separate"),
      webRoots: [fileURLToPath(new URL("../runtime", import.meta.url))],
      karstbox: () => ({ imageVersion: version }),
    });
    version = harness.boot!.version;
    await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
  }, 600_000);

  afterAll(async () => {
    await harness?.close();
  });

  it("archives every stored file as the pools and the folder Worker read it", async () => {
    exported = (await page("seedProject", {
      imageVersion: version,
      history: {
        name: HISTORY,
        path: "/workspace/.karst/state/accepted-history/history.sqlite",
        prefix: `history/${HISTORY}`,
      },
      store: { name: STORE, path: "/data.sqlite", prefix: `sqlite/${STORE}` },
      record: RECORD,
      registries: { [REGISTRY]: { [REGISTRY_KEY]: REGISTRY_RECORD, [DAMAGED_KEY]: DAMAGED } },
      folders: FOLDERS,
    })) as Record<string, string>;
    // The terminated seed left an uncheckpointed WAL beside each database, and no journal.
    expect(Object.keys(exported).sort()).toEqual([
      `history/${HISTORY}/workspace/.karst/state/accepted-history/history.sqlite`,
      `history/${HISTORY}/workspace/.karst/state/accepted-history/history.sqlite-wal`,
      `sqlite/${STORE}/data.sqlite`,
      `sqlite/${STORE}/data.sqlite-wal`,
    ]);

    const built = (await page("buildBackup", { imageVersion: version })) as {
      name: string;
      zip: string;
      locks: string[];
    };
    expect(built.name).toMatch(/^karst-backup-empty-\d{8}T\d{6}Z\.zip$/u);
    // Every store lock and folder lock the backup took is released.
    expect(built.locks).toEqual([]);
    const zip = unzipSync(fromBase64(built.zip));

    for (const [path, bytes] of Object.entries(exported))
      expect(zip[path], path).toEqual(fromBase64(bytes));
    // SQLite reads each archived database with its WAL commit.
    const store = `sqlite/${STORE}/data.sqlite`;
    expect(
      queryFiles(
        { "data.sqlite": zip[store]!, "data.sqlite-wal": zip[`${store}-wal`]! },
        "data.sqlite",
        "SELECT x FROM rows",
      ),
    ).toEqual([{ x: "uncheckpointed" }]);
    const history = `history/${HISTORY}/workspace/.karst/state/accepted-history/history.sqlite`;
    expect(
      queryFiles(
        { "history.sqlite": zip[history]!, "history.sqlite-wal": zip[`${history}-wal`]! },
        "history.sqlite",
        "SELECT body FROM accepted_entries",
      ),
    ).toEqual([{ body: "seed" }, { body: "acknowledged" }]);
    // The acknowledged commit is only in the WAL: no checkpoint ran before the Worker ended.
    expect(
      queryFiles(
        { "history.sqlite": zip[history]! },
        "history.sqlite",
        "SELECT body FROM accepted_entries",
      ),
    ).toEqual([{ body: "seed" }]);

    const folderPaths = [
      `folders/pi/${PI_AGENT}/settings.json`,
      "folders/outcomes/agent/one.json",
      "folders/secrets/.env",
    ];
    const read = (await page("readFolders", folderPaths)) as Record<string, string>;
    for (const path of folderPaths) expect(zip[path], path).toEqual(fromBase64(read[path]!));
    expect(zip[`folders/pi/${PI_AGENT}/auth.json`]).toBeUndefined();
    expect(zip[`folders/pi/${PI_AGENT}/karst-keys.json`]).toBeUndefined();
    expect(new TextDecoder().decode(zip["project.json"])).toBe(RECORD);

    const manifest = JSON.parse(new TextDecoder().decode(zip["karst-backup.json"])) as {
      schema: string;
      imageVersion: string;
      starter: string;
      formats: { history?: { userVersion: number; applicationId: number } };
      registries: Record<string, unknown>;
      files: { path: string; bytes: number; sha256: string }[];
      unreadable: unknown[];
      secrets: boolean;
    };
    expect(manifest).toMatchObject({
      schema: "karst.browser-backup.v1",
      imageVersion: version,
      starter: "empty",
      formats: { history: { userVersion: 14, applicationId: 1414678577 } },
      unreadable: [],
      secrets: true,
      resetPending: false,
    });
    // The registry's record as the JSON its bytes hold, not the bytes; a damaged record as it is.
    expect(manifest.registries).toEqual({
      sqlite: [
        [DAMAGED_KEY, DAMAGED],
        [REGISTRY_KEY, JSON.parse(REGISTRY_RECORD) as unknown],
      ],
    });
    const archived = Object.keys(zip)
      .filter((path) => path !== "karst-backup.json")
      .sort();
    expect(manifest.files.map((file) => file.path)).toEqual(archived);
    for (const file of manifest.files) {
      expect(file.bytes, file.path).toBe(zip[file.path]!.byteLength);
      expect(file.sha256, file.path).toBe(sha256(zip[file.path]!));
    }
  });

  it("Reset deletes the project", async () => {
    const folderPaths = ["folders/outcomes/agent/one.json", "folders/secrets/.env"];
    const reset = (await page("resetProject", {})) as { entries: string[]; locks: string[] };
    // The project is gone: no pool, no record, no marker, no folder file.
    for (const gone of [`.${HISTORY}`, `.${STORE}`, RECORD_FILE, ".host-karstbox-reset-pending"])
      expect(reset.entries, gone).not.toContain(gone);
    expect(reset.locks).toEqual([]);
    for (const path of folderPaths) expect(await page("folderReadable", path), path).toBe(false);
  });
});
