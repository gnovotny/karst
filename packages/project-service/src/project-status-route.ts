/**
 * `GET /__karst/project/status` (`@karst/helm/project-protocol`): what a replacement of the project
 * would lose beyond its history, read at each request and only then (karstbox's replay load asks
 * before it skips its confirmation, D15). A start creates no app database until the app has
 * collections or server code, so an untouched starter answers `appDatabase: false`.
 */
import { readFile } from "node:fs/promises";

import { withoutHostBlocks } from "@karst/chat/classifier-context-block";
import { KARST_REPLAY_MODEL_ID, KARST_REPLAY_PROVIDER_ID } from "@karst/chat/replay";
import type { ProjectConversationsV1, ProjectStatusV1 } from "@karst/helm/project-protocol";

import { listStoredConversations, type ConversationIndex } from "./conversation-store.js";
import type { DatabaseKindRetention } from "./database-retention.js";
import { piService } from "./pi-service.js";
import type { SessionMessageEntry } from "./pi-service-operations.js";
import { parseProjectEnvBytes } from "./project-env.js";
import type { ProjectReplaySlot } from "./replay-route.js";

export { PROJECT_STATUS_PATH } from "@karst/helm/project-protocol";

/** The route's view of the project. */
export interface ProjectStatusRouteV1 {
  read(): Promise<ProjectStatusV1>;
}

/**
 * Whether one message entry is the replay's (design "Replays only"): a system message (Pi records
 * the system prompt as one) or a tool result; an assistant message on
 * `karst-replay`/`replay`; a user message whose text, without the host blocks Karst appends (page context,
 * attachments, attached context), includes one of the replay's prompts, as the replay itself places
 * a request (`placeRequest`). Karst's records and automatic continuations are custom entries, not
 * message entries. Example: "build a tracker" with its page block is the replay's; "make it blue"
 * typed after the end is not, nor a page block whose page text holds a prompt.
 */
function replayMessage(entry: SessionMessageEntry, prompts: readonly string[]): boolean {
  switch (entry.role) {
    case "system":
    case "toolResult":
      return true;
    case "assistant":
      return entry.provider === KARST_REPLAY_PROVIDER_ID && entry.model === KARST_REPLAY_MODEL_ID;
    case "user": {
      const typed = withoutHostBlocks(entry.text ?? "");
      return prompts.some((prompt) => typed.includes(prompt));
    }
    default:
      return false;
  }
}

/**
 * The project's conversations against the replay the slot serves (`ProjectConversationsV1`):
 * `other` for a program or application row, or a stored session file with any message entry, on
 * any branch, that is not the replay's (every session file, while no replay is served); else
 * `replay` when a session file exists, `none` without one. A row without a session file yet (an
 * auto-created chat before its first turn) counts as none.
 */
export function projectConversations(options: {
  readonly projectRoot: string;
  readonly karstDirectory: string;
  readonly conversations: Pick<ConversationIndex, "rows">;
  readonly replay: Pick<ProjectReplaySlot, "current">;
}): () => Promise<ProjectConversationsV1> {
  return async () => {
    if (options.conversations.rows().some((row) => row.owner !== "helm")) return "other";
    const stored = await listStoredConversations(options.projectRoot, options.karstDirectory);
    if (stored.length === 0) return "none";
    const replay = options.replay.current();
    if (replay === undefined) return "other";
    const { prompts } = replay.view();
    for (const session of stored) {
      const messages = await piService.call("sessions.messages", { path: session.path });
      if (!messages.every((entry) => replayMessage(entry, prompts))) return "other";
    }
    return "replay";
  };
}

/**
 * `appDatabase`: a database of any kind is retained (`retention`, the kind-change inspection's
 * reading, which opens nothing). `envKeys`: the lines of the environment file at `environmentPath`
 * that are neither blank nor a comment, a malformed one included; none without the file.
 * `conversations`: `projectConversations`' reading. `starter`: the recorded starter's title.
 */
export function createProjectStatus(options: {
  readonly retention: DatabaseKindRetention;
  readonly environmentPath: string;
  readonly conversations: () => Promise<ProjectConversationsV1>;
  readonly starter: () => string | null;
}): ProjectStatusRouteV1 {
  return Object.freeze({
    async read() {
      let appDatabase = false;
      for (const kind of ["sqlite", "pglite", "postgres-managed"] as const) {
        if (await options.retention(kind)) {
          appDatabase = true;
          break;
        }
      }
      let bytes: Uint8Array;
      try {
        bytes = await readFile(options.environmentPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        bytes = new Uint8Array();
      }
      const envKeys = parseProjectEnvBytes(bytes).filter(
        (line) => line.kind === "entry" || line.kind === "malformed",
      ).length;
      const conversations = await options.conversations();
      return Object.freeze({
        revision: 3,
        appDatabase,
        envKeys,
        conversations,
        starter: options.starter(),
      });
    },
  });
}

const NO_STORE = { "cache-control": "private, no-store" } as const;

/** The route past the gate for a registered client: `GET` answers the status. */
export async function handleProjectStatus(
  request: Request,
  status: ProjectStatusRouteV1,
): Promise<Response> {
  if (request.method !== "GET")
    return new Response("project-method-refused", { status: 405, headers: NO_STORE });
  return new Response(JSON.stringify(await status.read()), {
    status: 200,
    headers: { "content-type": "application/json", ...NO_STORE },
  });
}
