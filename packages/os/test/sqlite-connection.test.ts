/**
 * What the core takes from its driver, over a `node:sqlite` driver of this file's own: the settings a
 * browser driver answers differently. The core's behaviour on Node is covered through
 * `openSqliteDatabaseSource` in `@karst/app-host`. A browser Worker loads the core, so its graph is
 * asserted free of Node imports here.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import {
  prepareSqliteConnection,
  sourceOverConnection,
  type SqliteConnection,
  type SqliteStatement,
} from "../src/sqlite-connection.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
// Use the release assembly's existing bundler without another os dependency.
const { build } = createRequire(join(REPO_ROOT, "packages/karst/package.json"))("esbuild");

async function nodeImportsOf(entry: string): Promise<readonly string[]> {
  const bundle: {
    metafile: { outputs: Record<string, { imports: readonly { path: string }[] }> };
  } = await build({
    absWorkingDir: REPO_ROOT,
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: "browser",
    format: "esm",
    metafile: true,
    // Any other Node builtin fails the build, since `platform: "browser"` cannot resolve it.
    external: ["node:*"],
  });
  return Object.values(bundle.metafile.outputs)
    .flatMap((output) => output.imports.map((imported) => imported.path))
    .filter((path) => path.startsWith("node:"));
}

describe("the SQLite core's module graph", () => {
  it("imports no Node module when bundled for a browser", async () => {
    await expect(nodeImportsOf("packages/os/src/sqlite-connection.ts")).resolves.toEqual([]);
  });

  it("is told apart from a module that does", async () => {
    await expect(nodeImportsOf("packages/app-host/src/database-port.ts")).resolves.toEqual(
      expect.arrayContaining(["node:async_hooks", "node:util/types"]),
    );
  });
});

describe("the core over a driver", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
  });

  async function databasePath(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), "karst-sqlite-connection-"));
    directories.push(directory);
    return join(directory, "data.sqlite");
  }

  function driver(
    path: string,
    journalMode: SqliteConnection["journalMode"],
  ): SqliteConnection & { yields: number } {
    const db = new DatabaseSync(path, { timeout: 0 });
    return {
      journalMode,
      backendId: "this-open",
      yields: 0,
      get isOpen() {
        return db.isOpen;
      },
      get isTransaction() {
        return db.isTransaction;
      },
      prepare: (sql) => db.prepare(sql) as SqliteStatement,
      exec: (sql) => {
        db.exec(sql);
      },
      function: (name, implementation) => {
        db.function(name, implementation);
      },
      close: () => {
        db.close();
      },
      async yield() {
        this.yields += 1;
        await new Promise<void>((resolve) => setImmediate(resolve));
      },
    };
  }

  it("opens in the driver's journal mode and answers its backend id", async () => {
    const path = await databasePath();
    const connection = driver(path, "wal");
    prepareSqliteConnection(connection, { path, projectInstanceId: "project" });
    expect(connection.prepare("PRAGMA journal_mode").get()).toMatchObject({
      journal_mode: "wal",
    });
    const source = sourceOverConnection(connection, 0);
    try {
      const { rows } = await source.run("select karst_backend_pid() as id", [], "object", "rows");
      expect(rows).toEqual([expect.objectContaining({ id: "this-open" })]);
    } finally {
      source.close();
    }
  });

  it("refuses a journal mode the file does not take", () => {
    // `:memory:` answers `memory` and no error.
    const connection = driver(":memory:", "wal");
    try {
      expect(() =>
        prepareSqliteConnection(connection, { path: ":memory:", projectInstanceId: "project" }),
      ).toThrow("cannot use journal mode wal");
    } finally {
      connection.close();
    }
  });

  it("yields through the driver once the interval passed", async () => {
    const path = await databasePath();
    const connection = driver(path, "wal");
    prepareSqliteConnection(connection, { path, projectInstanceId: "project" });
    const source = sourceOverConnection(connection, 0);
    try {
      await delay(10);
      await source.run("select 1", [], "object", "rows");
      expect(connection.yields).toBe(1);
    } finally {
      source.close();
    }
  });
});
