/**
 * The gateway calls `UserMenuView` and `InviteForm` make from the application's document
 * (`docs/specs/accounts.md`). Each takes the page's `fetch`, so a test can hand it a real gateway.
 * Every answer is read by its HTTP status first: a coded body adds its words, and nothing else does.
 */
import {
  ACCOUNTS_COMMANDS_PATH,
  AUTH_SIGN_OUT_PATH,
  SIGN_IN_PATH,
  SIGN_IN_VIEW_PATH,
} from "./gateway-auth";

export type AuthFetch = (url: string, init: RequestInit) => Promise<Response>;

/** A platform role an invite can grant; `null` grants none. */
export type InviteRole = null | "author" | "admin";
export const INVITE_ROLES: readonly InviteRole[] = Object.freeze([null, "author", "admin"]);

const failureMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * `message (CODE)`, as the sign-in page words a failure, from a coded body: the gate's flat
 * `{code, message}` or the accounts route's `{outcome: "refused", diagnostics: [...]}`. Any other
 * body, such as the plain-text answer of a service with no application, says only its status.
 */
async function answerText(response: Response, what: string): Promise<string> {
  try {
    const body = (await response.json()) as unknown;
    const coded = (value: unknown): value is { code: string; message: string } =>
      typeof value === "object" &&
      value !== null &&
      typeof (value as { code?: unknown }).code === "string" &&
      typeof (value as { message?: unknown }).message === "string";
    const first =
      typeof body === "object" &&
      body !== null &&
      Array.isArray((body as { diagnostics?: unknown }).diagnostics)
        ? (body as { diagnostics: unknown[] }).diagnostics[0]
        : body;
    if (coded(first)) return `${first.message} (${first.code})`;
  } catch {
    // Not JSON: the status below is all it says.
  }
  return `${what} answered HTTP ${String(response.status)}.`;
}

export type SignOutResult =
  | { readonly kind: "signed-out" }
  /** The session may still be valid, so the page stays signed in and shows `message`. */
  | { readonly kind: "failed"; readonly message: string };

/** Ends this session. Only a 200 removed it: any other answer cleared nothing. */
export async function signOut(fetch: AuthFetch): Promise<SignOutResult> {
  try {
    const response = await fetch(AUTH_SIGN_OUT_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      cache: "no-store",
    });
    if (response.ok) return { kind: "signed-out" };
    return { kind: "failed", message: await answerText(response, "Sign-out") };
  } catch (error) {
    return { kind: "failed", message: `You may still be signed in: ${failureMessage(error)}` };
  }
}

/**
 * Whether the gateway serves sign-in. Only a 404 says auth is disabled: a 503, whether the plain-text
 * answer of a service with no application or KST_ACCOUNT_STORE_UNAVAILABLE, and a network error say nothing about auth.
 */
export async function authDisabled(fetch: AuthFetch): Promise<boolean> {
  try {
    const response = await fetch(SIGN_IN_VIEW_PATH, { method: "GET", cache: "no-store" });
    void response.body?.cancel().catch(() => undefined);
    return response.status === 404;
  } catch {
    return false;
  }
}

/** The gateway's sign-in page, returning to `path` (a pathname and search) once signed in. */
export function signInHref(path: string): string {
  return `${SIGN_IN_PATH}?return=${encodeURIComponent(path)}`;
}

export type CreateInviteResult =
  /** `link` is the invite's address resolved against the page origin; it is shown once. */
  | { readonly kind: "created"; readonly link: string }
  | { readonly kind: "failed"; readonly message: string };

function accountsCommand(fetch: AuthFetch, command: Readonly<Record<string, unknown>>) {
  return fetch(ACCOUNTS_COMMANDS_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command),
    cache: "no-store",
  });
}

/**
 * Whether the caller can invite: a `status` read, which only an admin's succeeds. Any other answer,
 * whether signed out (401), not an admin (403), auth disabled (404), a fault or no answer, is `false`:
 * the form is for admins, so it shows no one else a failure.
 */
export async function canInvite(fetch: AuthFetch): Promise<boolean> {
  try {
    const response = await accountsCommand(fetch, { kind: "status" });
    void response.body?.cancel().catch(() => undefined);
    return response.status === 200;
  } catch {
    return false;
  }
}

/**
 * Makes one invite. `link` in the reply is a path and query; only its hash is stored, so this is the
 * one answer that carries it.
 */
export async function createInvite(
  fetch: AuthFetch,
  origin: string,
  invite: { readonly email?: string; readonly role: InviteRole },
): Promise<CreateInviteResult> {
  try {
    const response = await accountsCommand(fetch, {
      kind: "create-invite",
      role: invite.role,
      ...(invite.email === undefined ? {} : { email: invite.email }),
    });
    if (response.status !== 200)
      return { kind: "failed", message: await answerText(response, "Invite") };
    const body = (await response.json()) as { createdInvite?: { link?: unknown } };
    const link = body.createdInvite?.link;
    if (typeof link !== "string") throw new TypeError("the reply carries no invite link");
    return { kind: "created", link: new URL(link, origin).href };
  } catch (error) {
    return {
      kind: "failed",
      message: `The invite may not have been created: ${failureMessage(error)}`,
    };
  }
}
