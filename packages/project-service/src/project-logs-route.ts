/**
 * `GET /__karst/project/logs` (`docs/specs/helm.md#browser-routes`): reads the tail of the activity
 * log `karst start` appends. The file is never rotated, so a read seeks to the end and never takes
 * the whole file. Nothing is captured or stored here, and nothing is redacted: the log has no
 * redaction to apply (HRD-428).
 */
import { open } from "node:fs/promises";
import { join } from "node:path";

import {
  isProjectLogsCursor,
  PROJECT_LOGS_AFTER_PARAM,
  PROJECT_LOGS_MAX_BYTES,
  type ProjectLogsReadV1,
} from "@karst/helm/project-logs-protocol";

import { PROJECT_ACTIVITY_LOG_RELATIVE_PATH } from "./activity.js";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { projectHostFailed } from "./diagnostics.js";

export { PROJECT_LOGS_PATH } from "@karst/helm/project-logs-protocol";

/** The route's view of the log. */
export interface ProjectLogsRouteV1 {
  read(after: number | undefined): Promise<ProjectLogsReadV1>;
}

const NEWLINE = 0x0a;
const DECODER = new TextDecoder();

/**
 * Whole lines from `after` to the end of `path`, at most `maxBytes` of them, the newest kept. A
 * cursor past the end of the file names some earlier file: the read answers the tail, `truncated`.
 *
 * A window that opens inside a line drops that line's end, and a line still being appended waits for
 * its newline, so the cursor rests on a line start unless one line alone outgrew the window. Then the
 * cursor passes it, and the next read drops the rest of it as a window opening inside a line.
 */
export async function readProjectLogTail(
  path: string,
  after: number | undefined,
  maxBytes: number = PROJECT_LOGS_MAX_BYTES,
): Promise<ProjectLogsReadV1> {
  let handle;
  try {
    handle = await open(path, "r");
  } catch (error) {
    // The first activity event creates the file.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return Object.freeze({ revision: 1, lines: [], cursor: 0, truncated: false });
  }
  try {
    const { size } = await handle.stat();
    const floor = Math.max(0, size - maxBytes);
    const start = after === undefined || after > size ? floor : Math.max(after, floor);
    // One byte before the window says whether `start` opens a line.
    const from = Math.max(0, start - 1);
    const buffer = Buffer.allocUnsafe(size - from);
    const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, from);
    const bytes = buffer.subarray(0, bytesRead);
    const end = from + bytesRead;
    const opening = start === 0 ? -1 : bytes.indexOf(NEWLINE);
    const first = start === 0 ? 0 : opening === -1 ? bytesRead : opening + 1;
    const last = bytes.lastIndexOf(NEWLINE);
    const lines = last < first ? [] : DECODER.decode(bytes.subarray(first, last)).split("\n");
    const outgrown = lines.length === 0 && end - start >= maxBytes;
    return Object.freeze({
      revision: 1,
      lines,
      cursor: lines.length > 0 ? from + last + 1 : outgrown ? end : start,
      // With no line read the cursor stays, so nothing has been dropped yet.
      truncated: start !== (after ?? 0) || outgrown || (lines.length > 0 && first > 1),
    });
  } finally {
    await handle.close();
  }
}

/** The log at `<root>/.karst/logs/activity.log`. */
export function createProjectLogs(root: string): ProjectLogsRouteV1 {
  const path = join(root, PROJECT_ACTIVITY_LOG_RELATIVE_PATH);
  return Object.freeze({
    read: (after: number | undefined) =>
      readProjectLogTail(path, after).catch((error: unknown) => {
        throw projectHostFailed(
          path,
          "activity-log-read-failed",
          error instanceof Error ? error.message : String(error),
          error,
        );
      }),
  });
}

const NO_STORE = { "cache-control": "private, no-store" } as const;

function parseAfter(url: URL): number | undefined | null {
  const keys = [...url.searchParams.keys()];
  if (keys.length === 0) return undefined;
  if (keys.length > 1 || keys[0] !== PROJECT_LOGS_AFTER_PARAM) return null;
  const value = url.searchParams.get(PROJECT_LOGS_AFTER_PARAM)!;
  if (!/^\d{1,16}$/u.test(value)) return null;
  const after = Number(value);
  return isProjectLogsCursor(after) ? after : null;
}

/** Past the gate (with auth enabled, an author); the caller holds a registered client. */
export async function handleProjectLogs(
  request: Request,
  url: URL,
  logs: ProjectLogsRouteV1,
): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("project-method-refused", { status: 405, headers: NO_STORE });
  }
  const after = parseAfter(url);
  if (after === null) {
    return new Response("project-logs-invalid", { status: 400, headers: NO_STORE });
  }
  try {
    return Response.json(await logs.read(after), { headers: NO_STORE });
  } catch (error) {
    if (!isProjectDiagnosticError(error)) throw error;
    return Response.json(
      { code: error.code, fault: error.fault, message: error.message },
      { status: 500, headers: NO_STORE },
    );
  }
}
