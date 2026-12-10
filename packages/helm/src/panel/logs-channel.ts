/**
 * Browser transport of the Logs tab (`project-logs-protocol.ts`). The HTTP status is read first: 200
 * must be a read, 404 is unavailable, and any other status must be a coded refusal, the gate's or
 * the route's. A body that is neither is `unknown`.
 */
import { HELM_CLIENT_HEADER, readHelmClientId } from "@karst/chat/binding";
import {
  PROJECT_LOGS_AFTER_PARAM,
  PROJECT_LOGS_PATH,
  parseProjectLogsReadV1,
  parseProjectLogsRefusalV1,
  type ProjectLogsReadV1,
  type ProjectLogsRefusalV1,
} from "../project-logs-protocol";

export type LogsReply =
  | { readonly kind: "served"; readonly value: ProjectLogsReadV1 }
  | { readonly kind: "refused"; readonly refusal: ProjectLogsRefusalV1 }
  /** The service keeps no log, or the page has no client id. */
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly message: string };

export interface LogsChannel {
  read(after: number | undefined): Promise<LogsReply>;
}

export interface LogsChannelOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
}

/** A read is at most 256 KiB of text, which JSON can sextuple; this only stops a runaway body. */
const REPLY_MAX_CHARS = 2 * 1024 * 1024;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function readLogsResponse(status: number, body: string): LogsReply {
  if (status === 404) return { kind: "unavailable" };
  try {
    if (body.length > REPLY_MAX_CHARS) throw new TypeError("Logs response is too large.");
    const json = JSON.parse(body) as unknown;
    return status === 200
      ? { kind: "served", value: parseProjectLogsReadV1(json) }
      : { kind: "refused", refusal: parseProjectLogsRefusalV1(json) };
  } catch (error) {
    return { kind: "unknown", message: `Could not read the logs: ${message(error)}` };
  }
}

export function createLogsChannel(options: LogsChannelOptions): LogsChannel {
  return {
    read: async (after) => {
      const clientId = options.clientId();
      if (clientId === null) return { kind: "unavailable" };
      try {
        const query = after === undefined ? "" : `?${PROJECT_LOGS_AFTER_PARAM}=${String(after)}`;
        const response = await options.fetch(`${PROJECT_LOGS_PATH}${query}`, {
          headers: { [HELM_CLIENT_HEADER]: clientId },
          cache: "no-store",
        });
        return readLogsResponse(response.status, await response.text());
      } catch (error) {
        return { kind: "unknown", message: `Could not read the logs: ${message(error)}` };
      }
    },
  };
}

/** The current shell's channel. */
export function logsPageChannel(): LogsChannel {
  return createLogsChannel({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
  });
}
