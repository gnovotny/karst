import { PGlite } from "@electric-sql/pglite";

let initialized: Promise<Blob> | undefined;

/** The data directory `initdb` produces, dumped once per worker. */
function initializedDataDir(): Promise<Blob> {
  initialized ??= (async () => {
    const seed = new PGlite();
    await seed.waitReady;
    const dump = await seed.dumpDataDir("none");
    await seed.close();
    return dump;
  })();
  return initialized;
}

/**
 * A new PGlite with an empty database, in memory or at an unused `dataDir`. `new PGlite()` runs
 * `initdb` at about 1 s per open; restoring its dump takes about 0.2 s. To reopen a data directory
 * that already holds a database, use `new PGlite(dataDir)`.
 */
export async function openFreshPGlite(dataDir?: string): Promise<PGlite> {
  const database = new PGlite(dataDir, { loadDataDir: await initializedDataDir() });
  await database.waitReady;
  return database;
}
