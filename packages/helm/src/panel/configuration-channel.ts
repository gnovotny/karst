/**
 * Browser configuration transport (`docs/specs/helm.md#browser-routes`): one route, three
 * commands. Every reply is owned by `parseConfigurationReplyV1`; a body that is not one is `unknown`.
 */
import {
  CONFIGURATION_COMMANDS_PATH,
  parseConfigurationReplyV1,
  type ConfigurationChangeV1,
  type ConfigurationCommandV1,
  type ConfigurationDiagnosticV1,
  type ConfigurationStatusV1,
} from "../configuration-protocol";
import { HELM_CLIENT_HEADER, readHelmClientId } from "@karst/chat/binding";
import { errorText, requestFailureText } from "./request-failure";

export type ConfigurationReply =
  | { readonly kind: "served"; readonly value: ConfigurationStatusV1 }
  | { readonly kind: "refused"; readonly diagnostics: readonly ConfigurationDiagnosticV1[] }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly message: string };

export interface ConfigurationChannel {
  status(): Promise<ConfigurationReply>;
  /** Applies control changes to the file `basis` names; refused with KST_CONFIGURATION_CHANGED_ON_DISK if the file moved. */
  set(basis: string, changes: readonly ConfigurationChangeV1[]): Promise<ConfigurationReply>;
  /** Writes `text` as the whole file, byte for byte. */
  replace(basis: string, text: string): Promise<ConfigurationReply>;
}

export interface ConfigurationChannelOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
}

/** A status reply is at most the 64 KiB file plus its rows; the bound only stops a runaway body. */
const REPLY_MAX_CHARS = 1024 * 1024;

export function createConfigurationChannel(
  options: ConfigurationChannelOptions,
): ConfigurationChannel {
  const send = async (command: ConfigurationCommandV1): Promise<ConfigurationReply> => {
    const clientId = options.clientId();
    if (clientId === null) return { kind: "unavailable" };
    const effect = command.kind === "status" ? "read" : "write";
    let answered = false;
    try {
      const response = await options.fetch(CONFIGURATION_COMMANDS_PATH, {
        method: "POST",
        headers: { "content-type": "application/json", [HELM_CLIENT_HEADER]: clientId },
        body: JSON.stringify(command),
        cache: "no-store",
      });
      answered = true;
      if (response.status === 404) return { kind: "unavailable" };
      const body = await response.text();
      if (body.length > REPLY_MAX_CHARS)
        throw new TypeError("Configuration response is too large.");
      const reply = parseConfigurationReplyV1(JSON.parse(body));
      if (reply.outcome === "status") {
        if (response.status !== 200)
          throw new Error(
            `configuration service answered a status with HTTP ${String(response.status)}`,
          );
        return { kind: "served", value: reply };
      }
      if (response.status === 200)
        throw new Error("configuration service answered a refusal with HTTP 200");
      return { kind: "refused", diagnostics: reply.diagnostics };
    } catch (error) {
      return { kind: "unknown", message: requestFailureText(effect, answered, errorText(error)) };
    }
  };
  return {
    status: () => send({ kind: "status" }),
    set: (basis, changes) => send({ kind: "set", basis, changes }),
    replace: (basis, text) => send({ kind: "replace", basis, text }),
  };
}

/** The current shell's channel. */
export function configurationPageChannel(): ConfigurationChannel {
  return createConfigurationChannel({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
  });
}
