// `@karst/auth`: one better-auth instance per project over its own SQLite account store. A leaf of
// the package graph: it takes plain values and returns `Response`s. This module imports no library
// code, so loading it reads nothing from the environment.
import type {
  AccountSummary,
  InviteSummary,
  PlatformRole,
  PooledAccountDatabase,
} from "./account-store.js";
import type { AuthClient } from "./client-address.js";
import type { MailConfiguration, OidcProvider } from "./login-methods.js";
import { stripLibraryEnvironment } from "./library-environment.js";

export { withoutLibraryEnvironment } from "./library-environment.js";

export {
  ACCOUNT_EMAIL_MAX_LENGTH,
  ACCOUNT_NAME_MAX_LENGTH,
  AccountStoreRefusal,
} from "./diagnostics.js";
export type {
  AccountDatabase,
  AccountSummary,
  InviteSummary,
  PlatformRole,
  PooledAccountDatabase,
} from "./account-store.js";
export type { AuthClient } from "./client-address.js";
export type { MailConfiguration, OidcProvider } from "./login-methods.js";
export type { SignInMethods, SignInView } from "./sign-in-page.js";

export interface ProjectAuthOptions {
  /** `<root>/.karst/state/auth`. */
  readonly stateDirectory: string;
  /** The browser profile's store in its storage pool; absent, the store's files under `stateDirectory`. */
  readonly database?: PooledAccountDatabase;
  /** An `https` advertised origin marks cookies `Secure`; nothing else does. */
  readonly advertisedOrigin?: string;
  readonly signup: "invite" | "open";
  /** Credentials come resolved from the caller's `.env`. */
  readonly mail?: MailConfiguration;
  readonly oidc?: readonly OidcProvider[];
  /** The operator's terminal. Takes library error lines and console mail codes; never a log file. */
  readonly writeTerminal: (line: string) => void;
  /**
   * `auth.roles`; none when absent. A stored role outside it is held by nobody: no session read or
   * account list states it, so a rule naming a role the configuration has removed admits no one.
   */
  readonly appRoles?: readonly string[];
}

/**
 * What a request's cookie says. `null` is a real absence: no cookie, a bad signature, or a session that
 * expired, was revoked or whose user is gone. A store that could not answer is `fault`, never `null`.
 */
export type ProjectSessionRead =
  | {
      readonly kind: "session";
      readonly userId: string;
      /** As stored at creation; empty when the account was created with no name. */
      readonly name: string;
      /** The address the account signed up with. */
      readonly email: string;
      readonly sessionId: string;
      /** Milliseconds since the epoch. `get-session` can extend it later. */
      readonly expiresAt: number;
      readonly platformRole: PlatformRole | null;
      /** The app roles the account holds, sorted, within `appRoles`. */
      readonly roles: readonly string[];
    }
  | { readonly kind: "fault"; readonly response: Response }
  | null;

/** Which of a user's sessions a route's success ended: every one, exactly one, or all but one. */
export interface SessionsEnded {
  readonly userId: string;
  readonly sessions: "all" | { readonly only: string } | { readonly except: string };
}

/**
 * `newRole` is set on a role change, `null` when the change leaves no role: the sessions go on under
 * it, so a view it still admits stays, while a query binding closes either way and its refetch sees
 * the new role.
 */
export type OnSessionsEnded = (
  ended: SessionsEnded,
  newRole?: PlatformRole | null,
) => Promise<void>;

/**
 * A change to a user's app roles: their query bindings close, so a refetch reads under the new roles.
 * Nothing else ends: an app role opens no route, so no view, turn or generation depends on it.
 */
export type OnAppRolesChanged = (userId: string) => Promise<void>;

/** Everything an admin reads, from one transaction. */
export interface AccountsState {
  readonly accounts: readonly AccountSummary[];
  readonly invites: readonly InviteSummary[];
  /** `auth.roles`: what `setAppRoles` can give. */
  readonly appRoles: readonly string[];
}

/**
 * The closed results of an account operation. `done` carries the state as it stands after the change.
 * `createdInvite.link` is the invite's path and query, `issueAdminLink`'s form; only its hash is stored,
 * so this answer is the one place it exists.
 */
export type AccountsAnswer =
  | {
      readonly kind: "done";
      readonly state: AccountsState;
      readonly createdInvite?: { readonly id: string; readonly link: string };
    }
  /** Refused, with nothing changed: the caller is no longer an admin. */
  | { readonly kind: "not-admin" }
  /** Refused, with nothing changed: no admin would remain. */
  | { readonly kind: "last-admin" }
  /** Refused, with nothing changed: no account has this id. */
  | { readonly kind: "no-account" }
  /** Refused, with nothing changed: a role is not in `auth.roles`. */
  | { readonly kind: "unknown-role" }
  /** The store could not answer, and nothing changed: `response` carries KST_ACCOUNT_STORE_UNAVAILABLE. */
  | { readonly kind: "fault"; readonly response: Response };

/**
 * What an admin does to accounts and invites. The caller holds the gate; each operation is one
 * transaction on the store's one connection. The gate reads the role before a request's body arrives,
 * so each write reads `callerId`'s role again inside its transaction and answers `not-admin` if that
 * role is gone. `onSessionsEnded` runs after a change commits, before the answer, and its rejection
 * becomes a terminal line, as on `handle`.
 */
export interface ProjectAccounts {
  read(): Promise<AccountsAnswer>;
  /** A change to the user's role reports all of their sessions and the new role. */
  setRole(
    callerId: string,
    userId: string,
    role: PlatformRole | null,
    onSessionsEnded?: OnSessionsEnded,
  ): Promise<AccountsAnswer>;
  /** Replaces the user's app roles. A change reports them to `onAppRolesChanged`. */
  setAppRoles(
    callerId: string,
    userId: string,
    roles: readonly string[],
    onAppRolesChanged?: OnAppRolesChanged,
  ): Promise<AccountsAnswer>;
  createInvite(
    callerId: string,
    invite: {
      readonly email: string | null;
      readonly role: PlatformRole | null;
      readonly lifetimeMs: number;
    },
  ): Promise<AccountsAnswer>;
  revokeInvite(callerId: string, id: string): Promise<AccountsAnswer>;
  revokeSessions(
    callerId: string,
    userId: string,
    onSessionsEnded?: OnSessionsEnded,
  ): Promise<AccountsAnswer>;
}

export interface ProjectAuth {
  /**
   * Handles `/__karst/auth/*` and `/__karst/sign-in`. The caller has already applied its Host and Origin
   * rules. `onSessionsEnded` runs before a successful answer that ended sessions leaves. Its rejection
   * changes no answer: the sessions are gone either way, so it becomes a terminal line.
   */
  handle(
    request: Request,
    client?: AuthClient,
    onSessionsEnded?: OnSessionsEnded,
  ): Promise<Response>;
  /** The session a request's headers hold. Rejects nothing: `fault` carries the KST_ACCOUNT_STORE_UNAVAILABLE answer. */
  readSession(headers: Headers): Promise<ProjectSessionRead>;
  /** Whether a cookie of this name is this project's login state: the session or the held invite. */
  isLoginCookie(name: string): boolean;
  /**
   * While no admin exists: the path and query of a fresh admin link, invalidating the last. Null
   * when an admin exists.
   */
  issueAdminLink(): Promise<string | null>;
  readonly accounts: ProjectAccounts;
  close(): void;
}

/**
 * Cleans the environment, loads the library and opens the store. Everything, first-open migration
 * included, is done when this resolves, so a caller opens it before the port listens. Refuses with
 * `AccountStoreRefusal` (KST_ACCOUNT_STORE_UNAVAILABLE) on a store this build cannot use.
 */
export async function openProjectAuth(options: ProjectAuthOptions): Promise<ProjectAuth> {
  stripLibraryEnvironment();
  const { openProjectAuthInstance } = await import("./project-auth.js");
  return openProjectAuthInstance(options);
}
