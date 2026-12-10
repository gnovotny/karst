/**
 * Browser transport of the Secrets section (`docs/specs/helm.md#browser-routes`): one route,
 * two commands. Every reply is owned by `parseSecretsReplyV1`; a body that is not one is `unknown`.
 */
import {
  SECRETS_COMMANDS_PATH,
  parseSecretsReplyV1,
  type SecretChangeV1,
  type SecretsCommandV1,
  type SecretsDiagnosticV1,
  type SecretsStatusV1,
} from "../secrets-protocol";
import { HELM_CLIENT_HEADER, readHelmClientId } from "@karst/chat/binding";
import { errorText, requestFailureText } from "./request-failure";

export type SecretsReply =
  | { readonly kind: "served"; readonly value: SecretsStatusV1 }
  | { readonly kind: "refused"; readonly diagnostics: readonly SecretsDiagnosticV1[] }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly message: string };

export interface SecretsChannel {
  status(): Promise<SecretsReply>;
  /** Applies `changes` to the `.env` that `basis` names; refused with KST_ENV_FILE_CHANGED_ON_DISK if the file moved. */
  set(basis: string, changes: readonly SecretChangeV1[]): Promise<SecretsReply>;
}

export interface SecretsChannelOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
}

/** A status is a list of names and public values; the bound only stops a runaway body. */
const REPLY_MAX_CHARS = 1024 * 1024;

/** The service's code for a `basis` that is no longer the `.env` digest. */
export const SECRETS_STALE_CODE = "KST_ENV_FILE_CHANGED_ON_DISK";

export function createSecretsChannel(options: SecretsChannelOptions): SecretsChannel {
  const send = async (command: SecretsCommandV1): Promise<SecretsReply> => {
    const clientId = options.clientId();
    if (clientId === null) return { kind: "unavailable" };
    const effect = command.kind === "status" ? "read" : "write";
    let answered = false;
    try {
      const response = await options.fetch(SECRETS_COMMANDS_PATH, {
        method: "POST",
        headers: { "content-type": "application/json", [HELM_CLIENT_HEADER]: clientId },
        body: JSON.stringify(command),
        cache: "no-store",
      });
      answered = true;
      if (response.status === 404) return { kind: "unavailable" };
      const body = await response.text();
      if (body.length > REPLY_MAX_CHARS) throw new TypeError("Secrets response is too large.");
      const reply = parseSecretsReplyV1(JSON.parse(body));
      if (reply.outcome === "status") {
        if (response.status !== 200)
          throw new Error(`secrets service answered a status with HTTP ${String(response.status)}`);
        return { kind: "served", value: reply };
      }
      if (response.status === 200)
        throw new Error("secrets service answered a refusal with HTTP 200");
      return { kind: "refused", diagnostics: reply.diagnostics };
    } catch (error) {
      return { kind: "unknown", message: requestFailureText(effect, answered, errorText(error)) };
    }
  };
  return {
    status: () => send({ kind: "status" }),
    set: (basis, changes) => send({ kind: "set", basis, changes }),
  };
}

/** The current shell's channel. */
export function secretsPageChannel(): SecretsChannel {
  return createSecretsChannel({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
  });
}
