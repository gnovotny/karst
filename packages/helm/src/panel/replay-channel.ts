// The replay control route (`PROJECT_REPLAY_PATH`, `replay-route.ts`) from the page: `GET` reads the
// view, `POST` sends a command and answers the view. A project with no usable replay file answers a
// read 204 and a command 404; a command of another load, or one that reaches a closed replay, 409.
import { HELM_CLIENT_HEADER, readHelmClientId } from "@karst/chat/binding";
import {
  PROJECT_REPLAY_PATH,
  type ReplayControlCommandV1,
  type ReplayViewV1,
} from "@karst/chat/replay";
import { parseReplayView } from "./replay-model";

export type ReplayReply =
  | { readonly kind: "view"; readonly view: ReplayViewV1 }
  /** No replay file, or the page has no client id. */
  | { readonly kind: "unavailable" }
  /** The command's load is not the one the route serves (409 `project-replay-closed`). */
  | { readonly kind: "closed" }
  | { readonly kind: "failed"; readonly message: string };

export interface ReplayChannel {
  read(): Promise<ReplayReply>;
  send(command: ReplayControlCommandV1): Promise<ReplayReply>;
}

export interface ReplayChannelOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** A route answer as a reply: 200 a view, 204 or 404 unavailable, 409 closed, anything else a failure. */
export async function readReplayResponse(response: Response): Promise<ReplayReply> {
  if (response.status === 204 || response.status === 404) return { kind: "unavailable" };
  if (response.status === 409) {
    await response.body?.cancel();
    return { kind: "closed" };
  }
  const body = await response.text();
  if (response.status !== 200) return { kind: "failed", message: body.slice(0, 200) };
  try {
    return { kind: "view", view: parseReplayView(JSON.parse(body)) };
  } catch (error) {
    return { kind: "failed", message: message(error) };
  }
}

export function createReplayChannel(options: ReplayChannelOptions): ReplayChannel {
  const request = async (init: RequestInit): Promise<ReplayReply> => {
    const clientId = options.clientId();
    if (clientId === null) return { kind: "unavailable" };
    try {
      return await readReplayResponse(
        await options.fetch(PROJECT_REPLAY_PATH, {
          ...init,
          headers: { ...(init.headers as Record<string, string>), [HELM_CLIENT_HEADER]: clientId },
          cache: "no-store",
        }),
      );
    } catch (error) {
      return { kind: "failed", message: message(error) };
    }
  };
  return {
    read: () => request({ method: "GET" }),
    send: (command) =>
      request({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(command),
      }),
  };
}

/** The current shell's channel. */
export function replayPageChannel(): ReplayChannel {
  return createReplayChannel({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
  });
}
