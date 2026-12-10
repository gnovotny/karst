/**
 * `POST /__karst/accounts/commands` (`docs/specs/accounts.md#account-operations`): an admin lists
 * accounts and invites, sets platform and app roles, creates and revokes invites, and revokes sessions. Both
 * the service and the Helm channel parse with this module. The route exists only with `auth.enabled`
 * on, so with auth disabled the path answers as any unknown one does; it is not under `/__karst/auth/`,
 * whose routes run ahead of the gate.
 *
 * Replies: 200 with an `AccountsStatusV1` for every accepted command, whatever it changed; a refusal
 * is an `AccountsRefusalV1` with 415 (not a POST with a JSON content type), 400 (malformed body,
 * KST_HISTORY_REQUEST_INVALID), 413 (bound), 403 (KST_ROLE_REQUIRED, the caller stopped being an admin after the gate read their
 * role), 409 (KST_LAST_ADMIN_REMOVAL, no admin would remain; KST_HISTORY_REQUEST_INVALID, no account has this id or a role is not in
 * `auth.roles`) or 503 (KST_ACCOUNT_STORE_UNAVAILABLE, the
 * account store could not answer; nothing changed). Ahead of the route the gate answers its own flat
 * bodies: 401 KST_SIGN_IN_REQUIRED and 403 KST_ROLE_REQUIRED, with 503 KST_ACCOUNT_STORE_UNAVAILABLE on a fault of its reads
 * (`docs/specs/accounts.md#gate`).
 */
export const ACCOUNTS_COMMANDS_PATH = "/__karst/accounts/commands";
/**
 * Ends the caller's session: 200 once its row is gone. Any other answer, such as 503 KST_ACCOUNT_STORE_UNAVAILABLE, clears
 * nothing and the session stays valid (`docs/specs/accounts.md`).
 */
export const AUTH_SIGN_OUT_PATH = "/__karst/auth/sign-out";
/** The largest command body. */
export const ACCOUNTS_COMMAND_MAX_BYTES = 16 * 1024;
/** The longest id or email a command carries, in UTF-16 code units. */
export const ACCOUNTS_ID_MAX_LENGTH = 256;
export const ACCOUNTS_EMAIL_MAX_LENGTH = 320;
/** An invite's lifetime when `create-invite` names none, in hours. */
export const INVITE_LIFETIME_DEFAULT_HOURS = 7 * 24;
/** The longest lifetime `create-invite` admits, in hours. */
export const INVITE_LIFETIME_MAX_HOURS = 30 * 24;

/** What an account or invite can hold: `null` is no role, which is still a signed-in account. */
export const ACCOUNT_ROLES = Object.freeze([null, "author", "admin"] as const);
export type AccountRoleV1 = (typeof ACCOUNT_ROLES)[number];
/** The longest app role name and the most an account's list holds: `auth.roles`' own bounds. */
export const APP_ROLE_MAX_LENGTH = 64;
export const APP_ROLES_MAX = 64;

export interface AccountsDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}

/** An account: never a password, a session token or any hash. */
export interface AccountV1 {
  readonly id: string;
  /**
   * The address the account signed up with. With mail off nothing proves an address, so this is what
   * its holder typed (`docs/specs/accounts.md#login-methods`).
   */
  readonly email: string;
  readonly name: string;
  /** At most one; `null` when the account holds none. */
  readonly role: AccountRoleV1;
  /** Its app roles, sorted, within {@link AccountsStatusV1.appRoles}. */
  readonly roles: readonly string[];
  /** Milliseconds since the epoch. */
  readonly createdAt: number;
  /** Whether any of its session rows has not expired; a revocation makes this false. */
  readonly hasLiveSessions: boolean;
}

/** An invite: never its token or its hash. A new invite's link appears once, in `createdInvite`. */
export interface InviteV1 {
  /** Names it to `revoke-invite`, and derives from nothing secret. */
  readonly id: string;
  /**
   * The address it is bound to, compared case-insensitively to the claiming account's. With mail off
   * nothing proves an address, so this binds a typed string and proves nothing: whoever holds the link
   * can sign up as this address (`docs/specs/accounts.md#login-methods`).
   */
  readonly email: string | null;
  /** What it grants on a claim, if anything, which never lowers a role the claimer already holds. */
  readonly role: AccountRoleV1;
  readonly createdAt: number;
  readonly expiresAt: number;
  /** When a claim consumed it, or null. */
  readonly usedAt: number | null;
}

/**
 * The state after the command, from the transaction that made its change, so a success cannot be
 * misreported by a later read.
 */
export interface AccountsStatusV1 {
  readonly revision: 1;
  readonly outcome: "status";
  /** The account asking: the row a panel warns about before changing it. */
  readonly callerId: string;
  /** Oldest first. */
  readonly accounts: readonly AccountV1[];
  /** Oldest first: used and expired ones stay until revoked. */
  readonly invites: readonly InviteV1[];
  /** `auth.roles`, in the configuration's order: what `set-app-roles` can give. */
  readonly appRoles: readonly string[];
  /**
   * After `create-invite` alone. `link` is a path and query for the caller to resolve against its
   * origin; only the token's hash is stored, so no later reply can show it again.
   */
  readonly createdInvite?: { readonly id: string; readonly link: string };
}

export interface AccountsRefusalV1 {
  readonly revision: 1;
  readonly outcome: "refused";
  readonly diagnostics: readonly AccountsDiagnosticV1[];
}

export type AccountsReplyV1 = AccountsStatusV1 | AccountsRefusalV1;

/**
 * - `set-role`: takes effect on the user's next request and closes their live views; `null` removes
 *   the role and leaves the account signed in. Refused with KST_LAST_ADMIN_REMOVAL when no admin would remain; the
 *   caller may demote themselves otherwise.
 * - `set-app-roles`: replaces the account's app roles, each from `auth.roles`. Takes effect on the
 *   user's next request and closes only their query bindings.
 * - `create-invite`: `email` binds it to an address, and {@link InviteV1.email} says what that proves.
 *   `expiresInHours` is at most {@link INVITE_LIFETIME_MAX_HOURS}.
 * - `revoke-invite`: deletes the row, whatever its state; an id with no row changes nothing.
 * - `revoke-sessions`: ends every session of this user, the caller included, and closes their live
 *   views. The user's next request is signed out; a user with none changes nothing.
 */
export type AccountsCommandV1 =
  | { readonly kind: "status" }
  | { readonly kind: "set-role"; readonly userId: string; readonly role: AccountRoleV1 }
  | { readonly kind: "set-app-roles"; readonly userId: string; readonly roles: readonly string[] }
  | {
      readonly kind: "create-invite";
      readonly role: AccountRoleV1;
      readonly email?: string;
      readonly expiresInHours?: number;
    }
  | { readonly kind: "revoke-invite"; readonly inviteId: string }
  | { readonly kind: "revoke-sessions"; readonly userId: string };

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`Invalid accounts ${what}`);
  return value as Record<string, unknown>;
}
function exact(
  v: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(v);
  return (
    required.every((key) => Object.hasOwn(v, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}
function bounded(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}
const id = (value: unknown): value is string => bounded(value, ACCOUNTS_ID_MAX_LENGTH);
const role = (value: unknown): value is AccountRoleV1 =>
  (ACCOUNT_ROLES as readonly unknown[]).includes(value);
const appRole = (value: unknown): value is string => bounded(value, APP_ROLE_MAX_LENGTH);
const appRoles = (value: unknown): value is readonly string[] =>
  Array.isArray(value) &&
  value.length <= APP_ROLES_MAX &&
  value.every(appRole) &&
  new Set(value).size === value.length;
const time = (value: unknown): boolean => Number.isSafeInteger(value);
/** The shape of an address, not its truth: an `@` between two parts and no space or control character. */
const EMAIL = /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+$/u;

/** Owns a command body: exact keys, bounded ids, a known role, an address's shape and a lifetime in range. */
export function parseAccountsCommandV1(value: unknown): AccountsCommandV1 {
  const v = record(value, "command");
  if (v.kind === "status" && exact(v, ["kind"])) return Object.freeze({ kind: "status" });
  if (v.kind === "set-role" && exact(v, ["kind", "userId", "role"]) && id(v.userId) && role(v.role))
    return Object.freeze({ kind: "set-role", userId: v.userId, role: v.role });
  if (
    v.kind === "set-app-roles" &&
    exact(v, ["kind", "userId", "roles"]) &&
    id(v.userId) &&
    appRoles(v.roles)
  )
    return Object.freeze({
      kind: "set-app-roles",
      userId: v.userId,
      roles: Object.freeze([...v.roles]),
    });
  if (v.kind === "revoke-invite" && exact(v, ["kind", "inviteId"]) && id(v.inviteId))
    return Object.freeze({ kind: "revoke-invite", inviteId: v.inviteId });
  if (v.kind === "revoke-sessions" && exact(v, ["kind", "userId"]) && id(v.userId))
    return Object.freeze({ kind: "revoke-sessions", userId: v.userId });
  if (
    v.kind === "create-invite" &&
    exact(v, ["kind", "role"], ["email", "expiresInHours"]) &&
    role(v.role)
  ) {
    const { email, expiresInHours } = v;
    if (email !== undefined && !(bounded(email, ACCOUNTS_EMAIL_MAX_LENGTH) && EMAIL.test(email))) {
      throw new TypeError("Invalid invite email");
    }
    if (
      expiresInHours !== undefined &&
      !(
        Number.isSafeInteger(expiresInHours) &&
        (expiresInHours as number) > 0 &&
        (expiresInHours as number) <= INVITE_LIFETIME_MAX_HOURS
      )
    ) {
      throw new TypeError("Invalid invite lifetime");
    }
    return Object.freeze({
      kind: "create-invite",
      role: v.role,
      ...(email === undefined ? {} : { email: email as string }),
      ...(expiresInHours === undefined ? {} : { expiresInHours: expiresInHours as number }),
    });
  }
  throw new TypeError("Invalid accounts command");
}

function diagnostic(value: unknown): boolean {
  const d = record(value, "diagnostic");
  if (
    !exact(d, ["code", "fault", "message"], ["repair"]) ||
    !bounded(d.code, 48) ||
    !/^KST_[A-Z0-9_]+$/u.test(d.code) ||
    (d.fault !== "user" && d.fault !== "system") ||
    !bounded(d.message, 8192)
  )
    return false;
  if (d.repair === undefined) return true;
  const repair = record(d.repair, "repair");
  return (
    exact(repair, ["id", "params"]) &&
    bounded(repair.id, 128) &&
    repair.params !== null &&
    typeof repair.params === "object" &&
    !Array.isArray(repair.params)
  );
}

/** Owns one diagnostic: a reply's, or the gate's flat refusal body (`{code, fault, message, repair?}`). */
export function parseAccountsDiagnosticV1(value: unknown): AccountsDiagnosticV1 {
  if (!diagnostic(value)) throw new TypeError("Invalid accounts diagnostic");
  return value as AccountsDiagnosticV1;
}

function account(value: unknown): boolean {
  const a = record(value, "account");
  return (
    exact(a, ["id", "email", "name", "role", "roles", "createdAt", "hasLiveSessions"]) &&
    typeof a.id === "string" &&
    typeof a.email === "string" &&
    typeof a.name === "string" &&
    role(a.role) &&
    appRoles(a.roles) &&
    time(a.createdAt) &&
    typeof a.hasLiveSessions === "boolean"
  );
}

function invite(value: unknown): boolean {
  const i = record(value, "invite");
  return (
    exact(i, ["id", "email", "role", "createdAt", "expiresAt", "usedAt"]) &&
    typeof i.id === "string" &&
    (i.email === null || typeof i.email === "string") &&
    role(i.role) &&
    time(i.createdAt) &&
    time(i.expiresAt) &&
    (i.usedAt === null || time(i.usedAt))
  );
}

function createdInvite(value: unknown): boolean {
  if (value === undefined) return true;
  const c = record(value, "created invite");
  return exact(c, ["id", "link"]) && typeof c.id === "string" && typeof c.link === "string";
}

/** Owns a reply: a status of accounts and invites, or a coded refusal. */
export function parseAccountsReplyV1(value: unknown): AccountsReplyV1 {
  const v = record(value, "reply");
  if (
    v.revision === 1 &&
    v.outcome === "refused" &&
    exact(v, ["revision", "outcome", "diagnostics"]) &&
    Array.isArray(v.diagnostics) &&
    v.diagnostics.length > 0 &&
    v.diagnostics.length <= 16 &&
    v.diagnostics.every(diagnostic)
  ) {
    return value as AccountsRefusalV1;
  }
  if (
    v.revision === 1 &&
    v.outcome === "status" &&
    exact(
      v,
      ["revision", "outcome", "callerId", "accounts", "invites", "appRoles"],
      ["createdInvite"],
    ) &&
    typeof v.callerId === "string" &&
    Array.isArray(v.accounts) &&
    v.accounts.every(account) &&
    Array.isArray(v.invites) &&
    v.invites.every(invite) &&
    appRoles(v.appRoles) &&
    createdInvite(v.createdInvite)
  ) {
    return value as AccountsStatusV1;
  }
  throw new TypeError("Invalid accounts reply");
}
