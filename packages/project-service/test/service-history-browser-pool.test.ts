import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";

// The OPFS pool needs a browser; this fake stands in for its initialization so karstbox
// start's history open runs in Node. The pool's import and seeding are the os package's tests.
const pool = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  initializations: [] as Array<{ profile: unknown; root: string; options: object }>,
  releases: 0,
  /** A pool holding a real SQLite database (`nodeBackedBrowserHistoryDatabase`), when set. */
  backing: undefined as object | undefined,
}));
vi.mock("@karst/os/browser-sqlite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@karst/os/browser-sqlite")>()),
  initializeBrowserAcceptedHistoryDatabase: async (
    profile: unknown,
    root: string,
    options: object,
  ) => {
    pool.initializations.push({ profile, root, options });
    if (pool.backing !== undefined)
      return {
        ...pool.backing,
        releaseWriter: async () => {
          pool.releases += 1;
        },
      };
    return {
      kind: "opfs-sahpool" as const,
      hasFiles: () => pool.files.size !== 0,
      hasFile: (file: string) => pool.files.has(file),
      readFileHead: (file: string, length: number) => pool.files.get(file)?.slice(0, length),
      open: () => {
        throw new Error("this pool holds no SQLite database to open");
      },
      releaseWriter: async () => {
        pool.releases += 1;
      },
    };
  },
}));

import { createFileAcceptedProjectHistory } from "@karst/authoring/project-session";
import { catalogRecordRowV1 } from "@karst/nf-core";
import { nodeBackedBrowserHistoryDatabase } from "@karst/os/testing";

import { parseKarstConfiguration } from "../src/definition.js";
import type { ValidatedProjectRoot } from "../src/project-root.js";
import { openProjectServiceHistory } from "../src/session-composition.js";

const profile = Object.freeze({}) as BrowserRuntimeProfile;
const roots: string[] = [];

afterEach(async () => {
  pool.backing = undefined;
  pool.files.clear();
  pool.initializations.length = 0;
  pool.releases = 0;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(): Promise<ValidatedProjectRoot> {
  const root = await mkdtemp(join(tmpdir(), "karst-service-history-pool-"));
  roots.push(root);
  const karstDirectory = join(root, ".karst");
  const configurationPath = join(root, "karst.config.json");
  return {
    root,
    karstDirectory,
    configurationPath,
    socketsDirectory: join(karstDirectory, "sockets"),
    controlSocketPath: join(karstDirectory, "sockets", "control.sock"),
    configuration: parseKarstConfiguration(
      JSON.stringify({
        data: { database: { kind: "sqlite" } },
        authoring: { nativeFilesystem: false },
        agent: { protocols: ["patch", "source-edit"] },
      }),
      configurationPath,
    ),
  };
}

it("opens karstbox's pool once with its seeding hooks, and the start's close releases it", async () => {
  const selected = await project();
  const history = await openProjectServiceHistory(selected, { browserProfile: profile });
  expect(pool.initializations).toEqual([
    {
      profile,
      root: join(selected.karstDirectory, "state", "accepted-history"),
      options: {
        initialHistory: expect.any(Function),
        verifyInitialHistory: expect.any(Function),
      },
    },
  ]);
  // An empty pool is a fresh project: no head and no dependency files to install.
  expect(await history.loadHeadDependencyFiles()).toBeNull();
  await history.close();
  await history.close();
  expect(pool.releases).toBe(1);
});

it("hands the pool to the session opening, after which the start's close leaves it held", async () => {
  const history = await openProjectServiceHistory(await project(), { browserProfile: profile });
  const taken = history.take();
  expect(taken).toMatchObject({ database: { kind: "opfs-sahpool" }, recovered: undefined });
  expect(history.take()).toBeUndefined();
  await history.close();
  expect(pool.releases).toBe(0);
  await expect(history.loadHeadDependencyFiles()).rejects.toThrow(TypeError);
  await taken!.database!.releaseWriter();
});

it("refuses a pool holding only an orphan journal and releases it", async () => {
  const selected = await project();
  const path = join(selected.karstDirectory, "state", "accepted-history", "history.sqlite");
  pool.files.set(`${path}-journal`, Uint8Array.of(7, 11, 13));
  await expect(
    openProjectServiceHistory(selected, { browserProfile: profile }),
  ).rejects.toMatchObject({ code: "KST_HISTORY_LOCATION_NOT_EMPTY" });
  expect(pool.releases).toBe(1);
});

// A history written before the browser store moved to WAL (header bytes 18/19 = 1) is not converted.
it("refuses a rollback-mode history with the journal-mode notice and releases the pool", async () => {
  const selected = await project();
  const historyRoot = join(selected.karstDirectory, "state", "accepted-history");
  await createFileAcceptedProjectHistory(historyRoot, {
    sessionId: "rollback-session",
    walEpoch: "rollback-epoch",
    mode: "offline",
    nativeFilesystem: false,
  }).history.close();
  const path = join(historyRoot, "history.sqlite");
  const bytes = Uint8Array.from(await readFile(path));
  await rm(historyRoot, { recursive: true });
  bytes[18] = 1;
  bytes[19] = 1;
  pool.files.set(path, bytes);
  await expect(
    openProjectServiceHistory(selected, { browserProfile: profile }),
  ).rejects.toMatchObject({
    code: "KST_HISTORY_LOCATION_NOT_EMPTY",
    message:
      `KST_HISTORY_LOCATION_NOT_EMPTY: project history at ${historyRoot} was written in SQLite ` +
      "journal mode 1 (rollback); this runtime reads 2 (WAL). Reset starts a fresh project.",
  });
  expect(pool.releases).toBe(1);
});

it("creates a fresh OPFS history, writes a catalog record row and reads it after reopen", async () => {
  const selected = await project();
  const historyRoot = join(selected.karstDirectory, "state", "accepted-history");
  const browser = nodeBackedBrowserHistoryDatabase();
  pool.backing = browser.database;
  const created = createFileAcceptedProjectHistory(
    historyRoot,
    { sessionId: "pool-session", walEpoch: "pool-epoch", mode: "offline", nativeFilesystem: false },
    { database: browser.database },
  ).history;
  const record = {
    id: "i:one",
    item: "library:CollectionPage",
    version: `v:${"a".repeat(32)}`,
    seal: `b3:${"b".repeat(32)}`,
    fills: {},
  };
  const { digest, text } = catalogRecordRowV1(record);
  await created.writeCatalogRecords([{ digest, text }]);
  await created.close();

  const history = await openProjectServiceHistory(selected, { browserProfile: profile });
  const taken = history.take()!;
  expect(taken.recovered?.history.readCatalogRecords([digest])).toEqual(
    new Map([[digest, record]]),
  );
  await taken.recovered!.history.close();
  await taken.database!.releaseWriter();
  expect(pool.releases).toBe(1);
});
