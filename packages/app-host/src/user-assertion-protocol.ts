/** The carrier on every forwarded request. The gateway deletes any client value first. */
export const USER_ASSERTION_HEADER = "x-karst-user";

/**
 * The host control route that ends a user's live query bindings when their sessions or role change.
 * Bearer-only like the UI delivery routes; the gateway refuses it to browsers.
 */
export const QUERY_BINDING_CLOSE_PATH_V1 = "/__karst/query-bindings/close";

export const QUERY_BINDING_CLOSE_REQUEST_BYTES_V1 = 4 * 1024;

/** Which of the user's sessions: every one, exactly one, or every one but one. */
export type QueryBindingSessionsV1 =
  | "all"
  | { readonly only: string }
  | { readonly except: string };

export interface QueryBindingCloseRequestV1 {
  readonly userId: string;
  readonly sessions: QueryBindingSessionsV1;
}

const nonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

function ownSessions(value: unknown): QueryBindingSessionsV1 {
  if (value === "all") return "all";
  if (typeof value === "object" && value !== null) {
    const keys = Object.keys(value);
    const { only, except } = value as { readonly only?: unknown; readonly except?: unknown };
    if (keys.length === 1 && nonEmptyString(only)) return Object.freeze({ only });
    if (keys.length === 1 && nonEmptyString(except)) return Object.freeze({ except });
  }
  throw new TypeError("query binding close sessions are invalid");
}

export function ownQueryBindingCloseRequestV1(value: unknown): QueryBindingCloseRequestV1 {
  if (typeof value !== "object" || value === null || Object.keys(value).length !== 2) {
    throw new TypeError("query binding close request is invalid");
  }
  const { userId, sessions } = value as { readonly userId?: unknown; readonly sessions?: unknown };
  if (!nonEmptyString(userId)) throw new TypeError("query binding close user is invalid");
  return Object.freeze({ userId, sessions: ownSessions(sessions) });
}
