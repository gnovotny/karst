/**
 * The gateway's facts that the catalog's auth composites need in the application's document
 * (`docs/specs/accounts.md`). `@karst/auth` is a leaf that carries `better-auth`, and `@karst/helm`
 * depends on this package, so the catalog imports neither and keeps copies here of `@karst/auth`'s
 * `auth-routes.ts`, `sign-in-page.ts` and `diagnostics.ts`, and `@karst/helm`'s `accounts-protocol.ts`.
 * One shared table test, `packages/project-service/test/catalog-auth-composites.test.ts`, keeps each
 * value equal to its owner.
 */

/** The gateway's sign-in page; `?return=` is where it lands after signing in. */
export const SIGN_IN_PATH = "/__karst/sign-in";
/** The page's view as JSON. With auth disabled the path answers 404 (an unknown path). */
export const SIGN_IN_VIEW_PATH = "/__karst/auth/sign-in-view";
/** Ends the caller's session: only a 200 removed it; any other answer clears nothing. */
export const AUTH_SIGN_OUT_PATH = "/__karst/auth/sign-out";
/** An admin's account operations; with auth disabled the path answers as an unknown one. */
export const ACCOUNTS_COMMANDS_PATH = "/__karst/accounts/commands";

/** The gateway's routes under which every sign-in call is made. */
export const AUTH_BASE_PATH = "/__karst/auth";

/** The longest `name` an account can be created with, in UTF-16 code units. */
export const ACCOUNT_NAME_MAX_LENGTH = 256;

export interface SignInMethods {
  readonly emailCode: boolean;
  readonly oidc: readonly string[];
}

/** What can succeed from this origin and state; the body of `GET /__karst/auth/sign-in-view`. */
export interface SignInView {
  /** `oidc` is empty where the route would answer KST_OIDC_ORIGIN_INSECURE. */
  readonly methods: SignInMethods;
  readonly signup: "invite" | "open";
  readonly adminExists: boolean;
  /** The request's invite cookie holds an invite that can still be used. */
  readonly inviteHeld: boolean;
  /** No admin and no admin link held: no form can succeed. */
  readonly blocked: boolean;
  /** An invite's holder, or anyone once an admin exists with open sign-up. */
  readonly canCreateAccount: boolean;
}

export const STORE_UNAVAILABLE_MESSAGE =
  "The account store is unavailable. This is a server fault, not a signed-out state; retry once it recovers.";

/** Shown alone while the view is `blocked`. */
export const SIGN_IN_NO_ADMIN_MESSAGE =
  "This project has no admin yet. Open the admin link printed in the terminal where `karst start` is running to create the admin account.";
/** The Name input's hint, after what precedes it on each form. */
export const BLANK_NAME_HINT = "Leave blank and other members see your email.";
export const SIGN_IN_UNREACHABLE_MESSAGE =
  "Could not reach the server. Check the connection and try again.";
export const SIGN_IN_NO_SESSION_MESSAGE =
  "The server accepted the request but no session was started.";

/** The notice over the forms while an invite or admin link is held. */
export function inviteHeldNotice(view: Pick<SignInView, "adminExists" | "methods">): string {
  const how = view.methods.emailCode
    ? "Enter your email to get a code"
    : "Create an account to use it";
  return view.adminExists
    ? `You have an invite. ${how}.`
    : `Admin link accepted. ${how}: this account will administer this project.`;
}

/** The fixed words for each code the gateway page knows. */
export const SIGN_IN_MESSAGES: Readonly<Record<string, string>> = {
  KST_OIDC_EMAIL_UNVERIFIED:
    "The identity provider has not verified this email address, so no account was created. Verify it with the provider, or sign in with an email code.",
  KST_ACCOUNT_STORE_UNAVAILABLE: STORE_UNAVAILABLE_MESSAGE,
  KST_SIGN_UP_REFUSED:
    "Sign-up is not admitted: this project needs a valid invite, and until an admin exists, its admin link.",
  KST_INVITE_LINK_INVALID:
    "This invite or admin link is invalid, expired, used, or for another email address.",
  KST_OIDC_ORIGIN_INSECURE:
    "OIDC sign-in needs an https advertised origin or a loopback address; providers refuse a plain HTTP redirect to any other host.",
  KST_LOGIN_MAIL_FAILED:
    "The login code could not be sent, and no account changed. Request a new code once mail recovers.",
  KST_ACCOUNT_DETAILS_TOO_LONG:
    "No account was created: the name is over 256 characters or the email over 320. Use shorter ones; with single sign-on both come from the provider.",
  internal_server_error: STORE_UNAVAILABLE_MESSAGE,
  account_not_linked:
    "An account with this email already exists and is not linked to that provider. Sign in with your existing method.",
};

/**
 * `url`'s `return` parameter when it is a safe post-sign-in destination, else `undefined`. It is also
 * the OIDC `callbackURL`, so it follows the library's relative-URL rule (a single leading `/`, no
 * backslash or control character, no encoded separator in the path), and further refuses whitespace
 * and a path that normalises to `//`, which would land on a path that reads as another host's.
 */
export function validReturnPath(url: URL): string | undefined {
  const value = url.searchParams.get("return");
  if (
    value === null ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    /[\p{Cc}\s]/u.test(value)
  ) {
    return undefined;
  }
  const pathEnd = value.search(/[?#]/u);
  if (/%2f|%5c/iu.test(pathEnd === -1 ? value : value.slice(0, pathEnd))) return undefined;
  return new URL(value, url.origin).pathname.startsWith("//") ? undefined : value;
}
