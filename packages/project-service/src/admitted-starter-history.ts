import { readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  createFileAcceptedProjectHistory,
  type NativeAcceptedProjectHistory,
} from "@karst/authoring/project-session";
// The producer runs in Node on the build host, inside the browser release, whose build swaps
// `@karst/os/node` for the browser platform. This subpath keeps Node's SQLite.
import { nodeAcceptedHistoryDatabase } from "@karst/os/node/sqlite";
import { starterHistoryIdentity } from "@karst/catalog/starters";

/**
 * Fixed starter lineage, admitted by the release compiler on the build host. Its rows stay raw:
 * the browser, which opens the seed, has no zstd.
 */
export function createStarterHistory(
  historyRoot: string,
  imageVersion: string,
  contentHash: string,
): NativeAcceptedProjectHistory {
  return createFileAcceptedProjectHistory(
    historyRoot,
    {
      ...starterHistoryIdentity(imageVersion, contentHash),
      mode: "serving",
      nativeFilesystem: false,
    },
    { database: nodeAcceptedHistoryDatabase, rawRows: true },
  ).history;
}

/** Close the sole writer and produce one committed file for the browser importer. */
export async function closeStarterHistory(
  historyRoot: string,
  history: NativeAcceptedProjectHistory,
): Promise<void> {
  await history.close();
  const database = nodeAcceptedHistoryDatabase.open(
    join(historyRoot, "history.sqlite"),
    "readWrite",
  );
  try {
    // The browser opens the seed and reads no zstd row.
    const compressed = database
      .prepare("SELECT COUNT(*) AS count FROM canonical_objects WHERE codec LIKE '%+zstd%'")
      .get();
    if (compressed?.count !== 0)
      throw new Error(`starter history holds ${String(compressed?.count)} compressed rows`);
    const row = database.prepare("PRAGMA journal_mode=DELETE").get();
    if (row?.journal_mode !== "delete")
      throw new Error("starter history did not enter DELETE mode");
  } finally {
    database.close();
  }
  const files = await readdir(historyRoot);
  if (files.length !== 1 || files[0] !== "history.sqlite") {
    throw new Error(`starter history has unexpected files: ${JSON.stringify(files)}`);
  }
}
