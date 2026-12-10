// The always-on wire log: append-only JSONL beside `classifier.json`, one record per classifier call. Bodies as
// sent and received; never headers or the key. Local only: `.karst/` is git-ignored, and in the
// karstbox the file lives in the Pi profile, which export does not read.
//
// Size cap: when an append would take `classifier-wire.jsonl` past 8 MiB, the file is renamed to
// `classifier-wire.1.jsonl` (replacing the previous rotation) and a new file starts. At most about 16 MiB
// of log is kept; older calls are dropped. Appends and rotation are serialized per path in this
// process, across hook instances.
import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { ClassifierWireRecord } from "./client.js";
import { serializeByPath, type ClassifierFileLocation } from "./files.js";

export const CLASSIFIER_WIRE_LOG_FILE = "classifier-wire.jsonl";
export const CLASSIFIER_WIRE_LOG_ROTATED_FILE = "classifier-wire.1.jsonl";
export const CLASSIFIER_WIRE_LOG_MAX_BYTES = 8 * 1024 * 1024;

/** The wire log beside a settings file. */
export function classifierWireLogLocation(
  settings: ClassifierFileLocation,
): ClassifierFileLocation {
  return {
    path: join(dirname(settings.path), CLASSIFIER_WIRE_LOG_FILE),
    ...(settings.browserDirectory === undefined
      ? {}
      : { browserDirectory: settings.browserDirectory }),
  };
}

function bodyValue(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function currentSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

/** A `ClassifierClientOptions.onWire` hook appending to `location`. `maxBytes` exists for tests. */
export function createClassifierWireLog(
  location: ClassifierFileLocation,
  maxBytes = CLASSIFIER_WIRE_LOG_MAX_BYTES,
): (record: ClassifierWireRecord) => Promise<void> {
  return (record) => {
    const line = `${JSON.stringify({
      at: record.at,
      purpose: record.purpose,
      request: bodyValue(record.request),
      status: record.status,
      response: bodyValue(record.response),
      usage: record.usage,
    })}\n`;
    return serializeByPath(location.path, async () => {
      const directory = dirname(location.path);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const size = await currentSize(location.path);
      if (size > 0 && size + Buffer.byteLength(line, "utf8") > maxBytes)
        await rename(location.path, join(directory, CLASSIFIER_WIRE_LOG_ROTATED_FILE));
      await appendFile(location.path, line, { encoding: "utf8", mode: 0o600 });
    });
  };
}
