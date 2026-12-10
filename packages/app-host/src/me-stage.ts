// The per-request `ctx.me` stage: the gateway's signed assertion becomes the request's identity.
// It only verifies. Liveness is the gateway's: it reads the session on every request, in a store this
// process cannot reach, and states the result in the assertion.
import type { AccessCaller } from "@karst/db/collection-access";

import type { HostRequestHeaders } from "./http-exchange.js";
import { USER_ASSERTION_HEADER } from "./user-assertion-protocol.js";
import type { UserAssertionVerifier } from "./user-assertion.js";

/** The host's request identity. Frozen, so no consumer can change who a request acts for. */
export interface CtxMe {
  readonly id: string;
}

/** The identity one request established at the host's request boundary. */
export interface RequestUser {
  readonly me: CtxMe | null;
  /** The exact `x-karst-user` value that verified: the one value the anonymous perimeter admits. */
  readonly assertion?: string;
}

export const ANONYMOUS_REQUEST_USER: RequestUser = Object.freeze({ me: null });

/** Who a verified `me` is, as the assertion stated: the caller an access rule asks about. */
export interface AssertedCaller {
  readonly id: string;
  /** Possibly empty: an account created with no name keeps none. */
  readonly name: string;
  readonly email: string;
  readonly sessionId: string;
  /** Raw; {@link invocationAccessOf} flattens it for the rules. */
  readonly platformRole: "author" | "admin" | null;
  readonly roles: readonly string[];
}

/** Who an invocation's collection operations act for. Sent on every invocation with auth enabled. */
export interface InvocationAccess {
  readonly caller: AccessCaller | null;
  /** The entry is a `user`-scope program's. */
  readonly userScopeProgram: boolean;
}

/**
 * What each verified `me` was asserted with. Beside `me` rather than on it, because authored code
 * receives `me`; and with it rather than in a parameter, because every lease, mount and render that
 * captures a `me` then carries its session and roles without another verification.
 */
const assertedCallers = new WeakMap<CtxMe, AssertedCaller>();

/** Null signed out, and for a `me` no assertion verified. */
export function assertedCallerOf(me: CtxMe | null): AssertedCaller | null {
  return me === null ? null : (assertedCallers.get(me) ?? null);
}

/** What `currentUser()` answers in authored code. A copy, so it is never the `me` that keys the caller. */
export interface CurrentUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

/**
 * The value each crossing to authored code sends for `me`. Every non-null `me` a host holds came from
 * {@link verifiedAssertionUser}, so one with no asserted caller is a host fault, not an anonymous call.
 */
export function currentUserOf(me: CtxMe | null): CurrentUser | null {
  if (me === null) return null;
  const asserted = assertedCallers.get(me);
  if (asserted === undefined) throw new Error("current user has no verified assertion");
  return Object.freeze({ id: asserted.id, name: asserted.name, email: asserted.email });
}

export function assertedSessionOf(me: CtxMe | null): string | null {
  return assertedCallerOf(me)?.sessionId ?? null;
}

/**
 * The roles `me` was asserted with, as one comparable value; null signed out. Host memory only: a
 * query binding keeps it to refuse an attach under other roles, and it crosses no wire.
 */
export function assertedRolesOf(me: CtxMe | null): string | null {
  const asserted = assertedCallerOf(me);
  return asserted === null
    ? null
    : JSON.stringify([asserted.platformRole, ...[...asserted.roles].sort()]);
}

const PLATFORM_ROLE_NAMES = Object.freeze({
  admin: Object.freeze(["admin", "author"]),
  author: Object.freeze(["author"]),
});

/**
 * The one mapping from a request's `me` to the rules' caller: an admin's roles hold both `admin` and
 * `author`, so `{ role: "author" }` matches an admin with no special case. A `me` no assertion verified
 * answers undefined rather than a caller with no roles, and the Worker refuses that invocation KST_WORKER_INVOCATION_ACCESS_MISSING.
 */
export function invocationAccessOf(
  me: CtxMe | null,
  userScopeProgram = false,
): InvocationAccess | undefined {
  if (me === null) return Object.freeze({ caller: null, userScopeProgram });
  const asserted = assertedCallerOf(me);
  if (asserted === null) return undefined;
  const platform = asserted.platformRole === null ? [] : PLATFORM_ROLE_NAMES[asserted.platformRole];
  return Object.freeze({
    caller: Object.freeze({
      id: asserted.id,
      roles: Object.freeze([...platform, ...asserted.roles]),
    }),
    userScopeProgram,
  });
}

/** Null for every failure; the caller's one refusal (KST_USER_ASSERTION_INVALID) names none of them. */
/**
 * What a capture of the user holds after a later request: that request's `me` when it is the same
 * user, whose session may be newer and whose roles may have changed, so a binding minted from the
 * capture names a live session and a frame reads under current roles. A request without an assertion,
 * or as anyone else, leaves the capture as it is.
 */
export function atRequestSession(captured: CtxMe | null, me: CtxMe | null): CtxMe | null {
  return me !== null && me.id === captured?.id ? me : captured;
}

export function verifiedAssertionUser(
  token: string,
  verifier: UserAssertionVerifier,
  nowMs: number,
): CtxMe | null {
  const claims = verifier(token, nowMs);
  if (claims === null) return null;
  const me: CtxMe = Object.freeze({ id: claims.sub });
  assertedCallers.set(
    me,
    Object.freeze({
      id: claims.sub,
      name: claims.name,
      email: claims.email,
      sessionId: claims.sid,
      platformRole: claims.platformRole,
      roles: claims.roles,
    }),
  );
  return me;
}

/**
 * The request's identity, or undefined when it presents an assertion that does not verify. Without a
 * key the host has no user path: the header is not read here, and the anonymous perimeter refuses it.
 */
export function requestUserOf(
  headers: HostRequestHeaders,
  verifier: UserAssertionVerifier | undefined,
  nowMs: () => number,
): RequestUser | undefined {
  if (verifier === undefined) return ANONYMOUS_REQUEST_USER;
  const assertion = headers[USER_ASSERTION_HEADER];
  if (assertion === undefined) return ANONYMOUS_REQUEST_USER;
  const me = verifiedAssertionUser(assertion, verifier, nowMs());
  return me === null ? undefined : Object.freeze({ me, assertion });
}

/** The refusal for an assertion that does not verify. */
export function failedAssertionDiagnostic(): {
  readonly code: "KST_USER_ASSERTION_INVALID";
  readonly fault: "system";
  readonly message: string;
} {
  return { code: "KST_USER_ASSERTION_INVALID", fault: "system", message: "user assertion refused" };
}

/** The same refusal, thrown where a program's route asks who its request acts for. */
export class FailedAssertionError extends Error {
  readonly diagnostic = failedAssertionDiagnostic();

  constructor() {
    super(failedAssertionDiagnostic().message);
    this.name = "FailedAssertionError";
  }
}
