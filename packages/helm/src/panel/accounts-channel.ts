/**
 * Browser transport of the Accounts section (`accounts-protocol.ts`): one route, six commands.
 * A refusal reaches the browser in two shapes: the route's `AccountsRefusalV1` envelope, and the gate's
 * flat coded body (401 KST_SIGN_IN_REQUIRED, 403 KST_ROLE_REQUIRED, 503 KST_ACCOUNT_STORE_UNAVAILABLE). The HTTP status is read first.
 */
import {
  ACCOUNTS_COMMANDS_PATH,
  AUTH_SIGN_OUT_PATH,
  parseAccountsDiagnosticV1,
  parseAccountsReplyV1,
  type AccountRoleV1,
  type AccountsCommandV1,
  type AccountsDiagnosticV1,
  type AccountsStatusV1,
} from "../accounts-protocol";
import { HELM_CLIENT_HEADER, readHelmClientId } from "@karst/chat/binding";
import { errorText, requestFailureText, type RequestEffect } from "./request-failure";

export type AccountsReply =
  | { readonly kind: "served"; readonly value: AccountsStatusV1 }
  | { readonly kind: "refused"; readonly diagnostics: readonly AccountsDiagnosticV1[] }
  /** The route is absent (auth disabled) or the page has no client id. */
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly message: string };

export interface AccountsChannel {
  status(): Promise<AccountsReply>;
  setRole(userId: string, role: AccountRoleV1): Promise<AccountsReply>;
  setAppRoles(userId: string, roles: readonly string[]): Promise<AccountsReply>;
  createInvite(invite: {
    readonly role: AccountRoleV1;
    readonly email?: string;
  }): Promise<AccountsReply>;
  revokeInvite(inviteId: string): Promise<AccountsReply>;
  revokeSessions(userId: string): Promise<AccountsReply>;
}

export interface AccountsChannelOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
}

/** A status lists accounts and invites; the bound only stops a runaway body. */
const REPLY_MAX_CHARS = 1024 * 1024;

/**
 * Turns an HTTP status and its body text into a reply. 200 must be a status; any other status must
 * be a refusal, in the envelope or as the gate's flat body. A body that is neither is `unknown`,
 * with the message for the request's `effect`.
 */
export function readAccountsResponse(
  effect: RequestEffect,
  status: number,
  body: string,
): AccountsReply {
  if (status === 404) return { kind: "unavailable" };
  try {
    if (body.length > REPLY_MAX_CHARS) throw new TypeError("Accounts response is too large.");
    const json = JSON.parse(body) as unknown;
    if (status === 200) {
      const reply = parseAccountsReplyV1(json);
      if (reply.outcome !== "status")
        throw new Error("accounts service answered a refusal with HTTP 200");
      return { kind: "served", value: reply };
    }
    const flat = typeof json === "object" && json !== null && "code" in json;
    if (flat) return { kind: "refused", diagnostics: [parseAccountsDiagnosticV1(json)] };
    const reply = parseAccountsReplyV1(json);
    if (reply.outcome !== "refused")
      throw new Error(`accounts service answered a status with HTTP ${String(status)}`);
    return { kind: "refused", diagnostics: reply.diagnostics };
  } catch (error) {
    return { kind: "unknown", message: requestFailureText(effect, true, errorText(error)) };
  }
}

export function createAccountsChannel(options: AccountsChannelOptions): AccountsChannel {
  const send = async (command: AccountsCommandV1): Promise<AccountsReply> => {
    const clientId = options.clientId();
    if (clientId === null) return { kind: "unavailable" };
    const effect = command.kind === "status" ? "read" : "write";
    let answered = false;
    try {
      const response = await options.fetch(ACCOUNTS_COMMANDS_PATH, {
        method: "POST",
        headers: { "content-type": "application/json", [HELM_CLIENT_HEADER]: clientId },
        body: JSON.stringify(command),
        cache: "no-store",
      });
      answered = true;
      return readAccountsResponse(effect, response.status, await response.text());
    } catch (error) {
      return { kind: "unknown", message: requestFailureText(effect, answered, errorText(error)) };
    }
  };
  return {
    status: () => send({ kind: "status" }),
    setRole: (userId, role) => send({ kind: "set-role", userId, role }),
    setAppRoles: (userId, roles) => send({ kind: "set-app-roles", userId, roles }),
    createInvite: ({ role, email }) =>
      send({ kind: "create-invite", role, ...(email === undefined ? {} : { email }) }),
    revokeInvite: (inviteId) => send({ kind: "revoke-invite", inviteId }),
    revokeSessions: (userId) => send({ kind: "revoke-sessions", userId }),
  };
}

export type SignOutResult =
  | { readonly kind: "signed-out" }
  /** The session may still be valid, so the page changes nothing and shows `message`. */
  | { readonly kind: "failed"; readonly message: string };

/** Asks the service to end this session. Only a 200 counts: a document is served for one user. */
export async function signOut(
  fetch: (url: string, init: RequestInit) => Promise<Response>,
): Promise<SignOutResult> {
  try {
    const response = await fetch(AUTH_SIGN_OUT_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      cache: "no-store",
    });
    if (response.ok) return { kind: "signed-out" };
    const body = await response.text();
    try {
      const diagnostic = parseAccountsDiagnosticV1(JSON.parse(body));
      return { kind: "failed", message: `${diagnostic.code}: ${diagnostic.message}` };
    } catch {
      return { kind: "failed", message: `Sign-out answered HTTP ${String(response.status)}.` };
    }
  } catch (error) {
    return { kind: "failed", message: `You may still be signed in: ${errorText(error)}` };
  }
}

/** The current shell's channel. */
export function accountsPageChannel(): AccountsChannel {
  return createAccountsChannel({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
  });
}
