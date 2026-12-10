// The two chokepoints: every path in the library that creates a user goes through
// `databaseHooks.user.create.before`, and every path that creates a session through
// `session.create.before`. What the request carries reaches the hooks through this storage rather
// than the hook's context, so password, code and OIDC sign-ins behave the same.
import type { BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import type { AccountStore, ValidInvite } from "./account-store.js";
import {
  ACCOUNT_EMAIL_MAX_LENGTH,
  ACCOUNT_NAME_MAX_LENGTH,
  type AdmissionRefusalCode,
} from "./diagnostics.js";
import type { SessionsEnded } from "./index.js";
import type { LoginMail } from "./login-methods.js";
import { AsyncLocalStorage } from "./request-turns.js";

const storage = new AsyncLocalStorage<RequestAdmission>();

/** One request's admission state, opened by `handle` around the library's handler. */
export interface RequestAdmission {
  /** The hash of the invite cookie's token. The hook clears it when an open sign-up ignores it. */
  inviteHash: string | undefined;
  /** An open sign-up found a dead invite in the cookie, so the answer removes the cookie. */
  dropInviteCookie: boolean;
  /** Open mode let a user with no admission have a session; `handle` writes it once it can. */
  openAdmissionPending: boolean;
  createdUserId: string | undefined;
  createdSession: { readonly token: string; readonly userId: string } | undefined;
  /** Set before the hook throws: whatever the library makes of the throw, this is the answer. */
  refusal: AdmissionRefusalCode | undefined;
  /** Sent after the library's transaction ends, which must not span a mail server's round trip. */
  readonly mail: LoginMail[];
  /** Set on a session route that holds a signed session cookie: what its answer must agree with. */
  sessionCheck: SessionCheck | undefined;
  /** Read before the handler, which removes the row: what this route ends if it answers success. */
  sessionsEnded: SessionsEnded | undefined;
}

export interface SessionCheck {
  readonly token: string;
  /** The live sessions a success claims to have removed. */
  readonly mustBeRemoved: readonly string[];
}

/**
 * The routes whose answers the library can get wrong during a store fault, and which of the holder's
 * sessions each removes. Its session middleware turns any failure to read or refresh the session
 * into "no session", which answers 401 (`getSessionFromCtx`), and its session delete skips itself
 * without an error when its first read fails, which answers 200 (`deleteWithHooks`). `get-session`
 * is not here: it does not go through that middleware, and answers such a failure 500.
 */
const SESSION_ROUTE_REMOVES: Readonly<
  Record<
    string,
    (body: { readonly revokeOtherSessions?: unknown } | undefined) => "none" | "all" | "others"
  >
> = {
  "/set-password": () => "none",
  "/list-accounts": () => "none",
  "/revoke-sessions": () => "all",
  "/revoke-other-sessions": () => "others",
  "/change-password": (body) => (body?.revokeOtherSessions === true ? "all" : "none"),
};

export const isSessionCheckedRoute = (path: string) => Object.hasOwn(SESSION_ROUTE_REMOVES, path);

/** Runs before the library's handler, while the sessions a revocation will remove still exist. */
export function expectSessionAnswer(
  store: AccountStore,
  path: string,
  body: { readonly revokeOtherSessions?: unknown } | undefined,
  token: string,
): void {
  const admission = storage.getStore();
  if (admission === undefined) throw new Error("session route outside a request");
  const removes = SESSION_ROUTE_REMOVES[path]?.(body) ?? "none";
  const held = removes === "none" ? [] : store.liveSessionTokensOfHolder(token);
  admission.sessionCheck = {
    token,
    mustBeRemoved: removes === "others" ? held.filter((other) => other !== token) : held,
  };
  if (removes === "none") return;
  const holder = store.readSessionHolder(token);
  if (holder === undefined) return;
  admission.sessionsEnded = {
    userId: holder.userId,
    // `change-password` with revocation removes this session too, and its new one has no bindings yet.
    sessions: removes === "all" ? "all" : { except: holder.sessionId },
  };
}

/** Sign-out's own delete comes next, so this is the last read that can name the session. */
export function expectSignOut(store: AccountStore, token: string): void {
  const admission = storage.getStore();
  if (admission === undefined) throw new Error("sign-out outside a request");
  const holder = store.readSessionHolder(token);
  if (holder === undefined) return;
  admission.sessionsEnded = { userId: holder.userId, sessions: { only: holder.sessionId } };
}

/**
 * Whether the store contradicts the library's answer. Comparing answers rather than probing store
 * health is what catches a one-shot fault and a write outage, both of which pass a read before and
 * after. A store that cannot answer this throws, which codes the request the same way.
 */
export function answerContradictsStore(
  store: AccountStore,
  { token, mustBeRemoved }: SessionCheck,
  status: number,
): boolean {
  if (status === 401) return store.sessionIsLive(token);
  return status < 400 && mustBeRemoved.some((removed) => store.sessionIsLive(removed));
}

export function newAdmission(inviteHash: string | undefined): RequestAdmission {
  return {
    inviteHash,
    dropInviteCookie: false,
    openAdmissionPending: false,
    createdUserId: undefined,
    createdSession: undefined,
    refusal: undefined,
    mail: [],
    sessionCheck: undefined,
    sessionsEnded: undefined,
  };
}

export function runWithAdmission<T>(admission: RequestAdmission, work: () => Promise<T>) {
  return storage.run(admission, work);
}

export function queueLoginMail(mail: LoginMail): void {
  const admission = storage.getStore();
  if (admission === undefined) throw new Error("login mail outside a request");
  admission.mail.push(mail);
}

function refuse(admission: RequestAdmission, code: AdmissionRefusalCode): never {
  admission.refusal = code;
  // The status here is never answered: the wrapper answers from `refusal`.
  throw new APIError("BAD_REQUEST", { code, message: code });
}

const fitsEmail = (invite: ValidInvite, email: string) =>
  invite.email === null || invite.email.toLowerCase() === email;

/**
 * Validates and does not consume: a mistyped email must not burn the admin link. Runs for a new
 * user, and for a session whose user has no admission, so a user a failed claim left behind gets no
 * session until an invite is claimed.
 */
function admit(
  store: AccountStore,
  signup: "invite" | "open",
  admission: RequestAdmission,
  email: string,
): void {
  const { inviteHash } = admission;
  const invite =
    inviteHash === undefined ? undefined : store.readValidInvite(inviteHash, Date.now());
  const fits = invite !== undefined && fitsEmail(invite, email);
  /** A cookie holding a used, expired or unknown invite, or one for another address. */
  const dead = inviteHash !== undefined && !fits;

  if (!store.adminExists()) {
    // Even with `signup: "open"`: the first account is the admin, so it needs the printed link.
    if (fits && invite.role === "admin") return;
    refuse(admission, dead ? "KST_INVITE_LINK_INVALID" : "KST_SIGN_UP_REFUSED");
  }
  if (signup === "invite") {
    if (fits) return;
    refuse(admission, dead ? "KST_INVITE_LINK_INVALID" : "KST_SIGN_UP_REFUSED");
  }
  if (dead) {
    admission.inviteHash = undefined;
    admission.dropInviteCookie = true;
  }
}

function currentAdmission(what: string): RequestAdmission {
  const admission = storage.getStore();
  // Every route reaches the library through `handle`; anything else is not admitted.
  if (admission === undefined) throw new Error(`${what} outside a request`);
  return admission;
}

/** `sign-up/email` ahead of the library; the user hook then runs this again, to the same answer. */
export function admitSignUp(store: AccountStore, signup: "invite" | "open", email: string): void {
  admit(store, signup, currentAdmission("sign-up"), email.toLowerCase());
}

/**
 * Whether a sign-in code goes to this address. Before an admin only the admin link's holder gets
 * mail. In invite mode an address with no account gets mail only with an invite that fits it, since
 * nothing else could use the code. Open mode mails anyone (HRD-414).
 */
export function mayMailCode(
  store: AccountStore,
  signup: "invite" | "open",
  email: string,
): boolean {
  const lowered = email.toLowerCase();
  const { inviteHash } = currentAdmission("code mail");
  const invite =
    inviteHash === undefined ? undefined : store.readValidInvite(inviteHash, Date.now());
  const fits = invite !== undefined && fitsEmail(invite, lowered);
  if (!store.adminExists()) return fits && invite.role === "admin";
  return signup === "open" || fits || store.userExists(lowered);
}

/** Keeps a provider's ID token out of the store: nothing reads it, and the library stores it in clear. */
function withoutIdToken<T extends { idToken?: string | null | undefined }>(account: T) {
  return account.idToken === undefined ? undefined : { data: { ...account, idToken: null } };
}

export function databaseHooks(
  store: AccountStore,
  signup: "invite" | "open",
  mailOn: boolean,
): NonNullable<BetterAuthOptions["databaseHooks"]> {
  return {
    user: {
      create: {
        async before(user) {
          const admission = currentAdmission("user creation");
          // With mail on no unverified account ever exists: `invite.email` and admission rows mean an
          // address someone proved, and an unverified row with a credential is a takeover in waiting.
          if (mailOn && user.emailVerified !== true) refuse(admission, "KST_OIDC_EMAIL_UNVERIFIED");
          admit(store, signup, admission, user.email.toLowerCase());
          // Refused, not cut: a provider's name is the user's only one, since nothing changes it later.
          if (
            user.name.length > ACCOUNT_NAME_MAX_LENGTH ||
            user.email.length > ACCOUNT_EMAIL_MAX_LENGTH
          ) {
            refuse(admission, "KST_ACCOUNT_DETAILS_TOO_LONG");
          }
        },
        async after(user) {
          const admission = storage.getStore();
          if (admission !== undefined) admission.createdUserId = user.id;
        },
      },
    },
    session: {
      create: {
        async before(session) {
          const admission = currentAdmission("session creation");
          if (store.isAdmitted(session.userId)) return;
          admit(store, signup, admission, store.readUserEmail(session.userId).toLowerCase());
          // Not before an admin exists: the only admission then is the admin link's, whose failed
          // claim must leave a user with no row, gated here.
          if (signup === "open" && store.adminExists()) admission.openAdmissionPending = true;
        },
        async after(session) {
          const admission = storage.getStore();
          if (admission !== undefined) {
            admission.createdSession = { token: session.token, userId: session.userId };
          }
        },
      },
    },
    account: {
      create: { before: async (account) => withoutIdToken(account) },
      update: { before: async (account) => withoutIdToken(account) },
    },
  };
}
