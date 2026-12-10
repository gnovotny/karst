// Classifier stores over a temporary directory: `state/classifier.json` and Pi's files in `agent/`. A test saves a
// provider credential the way Pi does, as an `auth.json` entry.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ClassifierProvider } from "@karst/classifier/client";
import {
  classifierStoresAt,
  piAgentDirectoryPaths,
  type ClassifierStores,
} from "../../src/classifier-stores.js";

export function classifierStoresIn(root: string): ClassifierStores {
  return classifierStoresAt(
    { path: join(root, "state", "classifier.json") },
    piAgentDirectoryPaths(join(root, "agent")),
  );
}

/** Save (or with `null`, remove) an API key for `provider` in `<root>/agent/auth.json`. */
export async function savePiApiKey(
  root: string,
  key: string | null,
  provider: ClassifierProvider = "typesafe",
): Promise<void> {
  const path = join(root, "agent", "auth.json");
  await mkdir(join(root, "agent"), { recursive: true });
  const current: Record<string, unknown> = await readFile(path, "utf8").then(
    (text) => JSON.parse(text) as Record<string, unknown>,
    () => ({}),
  );
  const { [provider]: _removed, ...rest } = current;
  await writeFile(
    path,
    `${JSON.stringify(key === null ? rest : { ...rest, [provider]: { type: "api_key", key } })}\n`,
    { mode: 0o600 },
  );
}
