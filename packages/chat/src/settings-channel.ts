// The project-wide settings channel (`/__karst/settings*`, `settings-protocol.ts`): the Helm
// panel's Settings and Providers and the chat's model and route pickers read it. Settings are
// project-wide; only `apply` names a conversation. Plain TS without JSX.

import {
  SETTINGS_COMMANDS_PATH,
  SETTINGS_LAUNCH_PATH,
  SETTINGS_LOGIN_ANSWER_PATH,
  SETTINGS_LOGIN_PATH,
  SETTINGS_PATH,
  SETTINGS_REPLY_MAX_BYTES,
  parseSettingsCommandResultV1,
  parseSettingsLaunchV1,
  parseSettingsLoginEventV2,
  parseSettingsSnapshotV1,
  type SettingsCommandResultV1,
  type SettingsCommandV1,
  type SettingsLaunchV1,
  type SettingsLoginAnswerV1,
  type SettingsLoginEventV2,
  type SettingsSnapshotV1,
} from "./settings-protocol";
import { HELM_CLIENT_HEADER, readHelmClientId } from "./binding";

export interface SettingsChannel {
  /** The conversation Settings describes and applies to (Helm: the panel's selection); null for none. */
  conversation(): string | null;
  /** Project settings; with `conversationId`, `running` describes that conversation's live child. */
  read(conversationId?: string | null): Promise<SettingsSnapshotV1>;
  /** The launch selection and whether a login is required. Lighter than `read`: one Pi configuration read, no classifier reads. */
  readLaunch(): Promise<SettingsLaunchV1>;
  command(command: SettingsCommandV1, signal?: AbortSignal): Promise<SettingsCommandResultV1>;
  nextLogin(attemptId: string, signal: AbortSignal): Promise<SettingsLoginEventV2>;
  answer(answer: SettingsLoginAnswerV1): Promise<void>;
}
export interface SettingsChannelOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
  /** The selected conversation. Defaults to none. */
  readonly conversation?: () => string | null;
}

/** A settings route refused the request with a coded diagnostic. */
export class SettingsRefusedError extends Error {
  constructor(readonly diagnostic: NonNullable<SettingsCommandResultV1["error"]>) {
    super(diagnostic.message);
    this.name = "SettingsRefusedError";
  }
}

async function failure(response: Response): Promise<Error> {
  try {
    const body = await response.text();
    // The gateway's refusals are command results with an empty id.
    const error =
      body.length <= 4096 ? parseSettingsCommandResultV1(JSON.parse(body), "").error : undefined;
    if (error !== undefined) return new SettingsRefusedError(error);
  } catch {
    /* not a coded refusal */
  }
  return new Error(`Settings request failed (HTTP ${response.status}).`);
}

async function json(response: Response): Promise<unknown> {
  if (!response.ok) throw await failure(response);
  const body = await response.text();
  if (body.length > SETTINGS_REPLY_MAX_BYTES)
    throw new TypeError("Settings response is too large.");
  return JSON.parse(body) as unknown;
}

export function createSettingsChannel(options: SettingsChannelOptions): SettingsChannel {
  const headers = (): HeadersInit => {
    const clientId = options.clientId();
    if (clientId === null) throw new Error("This page has no project client identity.");
    return { "content-type": "application/json", [HELM_CLIENT_HEADER]: clientId };
  };
  return {
    conversation: () => options.conversation?.() ?? null,
    async read(conversationId) {
      const path =
        conversationId === undefined || conversationId === null
          ? SETTINGS_PATH
          : `${SETTINGS_PATH}?conversationId=${encodeURIComponent(conversationId)}`;
      return parseSettingsSnapshotV1(
        await json(
          await options.fetch(path, {
            method: "GET",
            headers: headers(),
            cache: "no-store",
          }),
        ),
      );
    },
    async readLaunch() {
      return parseSettingsLaunchV1(
        await json(
          await options.fetch(SETTINGS_LAUNCH_PATH, {
            method: "GET",
            headers: headers(),
            cache: "no-store",
          }),
        ),
      );
    },
    async command(command, signal) {
      return parseSettingsCommandResultV1(
        await json(
          await options.fetch(SETTINGS_COMMANDS_PATH, {
            method: "POST",
            headers: headers(),
            body: JSON.stringify(command),
            cache: "no-store",
            signal,
          }),
        ),
        command.id,
      );
    },
    async nextLogin(attemptId, signal) {
      return parseSettingsLoginEventV2(
        await json(
          await options.fetch(`${SETTINGS_LOGIN_PATH}?attemptId=${encodeURIComponent(attemptId)}`, {
            method: "GET",
            headers: headers(),
            cache: "no-store",
            signal,
          }),
        ),
        attemptId,
      );
    },
    async answer(answer) {
      const response = await options.fetch(SETTINGS_LOGIN_ANSWER_PATH, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(answer),
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`Login response failed (HTTP ${response.status}).`);
      const body = await response.text();
      if (body.length > 4096) throw new TypeError("Login response is too large.");
      if (body.length > 0) {
        const value = JSON.parse(body) as unknown;
        if (value === null || typeof value !== "object" || Array.isArray(value))
          throw new TypeError("Invalid login response");
        const result = value as Record<string, unknown>;
        if (
          result.revision !== 1 ||
          typeof result.ok !== "boolean" ||
          Object.keys(result).some((key) => !["revision", "ok", "error"].includes(key))
        ) {
          throw new TypeError("Invalid login response");
        }
        if (!result.ok)
          throw new Error("Login answer was refused. Refresh settings before retrying.");
      }
    },
  };
}

/** The page's settings routes under this page's project client identity; `conversation` defaults to none. */
export function settingsPageChannel(conversation?: () => string | null): SettingsChannel {
  return createSettingsChannel({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
    ...(conversation === undefined ? {} : { conversation }),
  });
}
