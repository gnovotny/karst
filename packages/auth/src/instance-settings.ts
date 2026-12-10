// The fixed better-auth settings. Each value that has an environment-derived default is explicit,
// so `NODE_ENV` and the `BETTER_AUTH_*` family decide nothing about an instance.
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import type { AccountStore } from "./account-store.js";
import { AUTH_BASE_PATH } from "./auth-routes.js";
import { CLIENT_ADDRESS_HEADER } from "./client-address.js";
import {
  admitSignUp,
  databaseHooks,
  expectSessionAnswer,
  expectSignOut,
  isSessionCheckedRoute,
  mayMailCode,
} from "./admission.js";
import { loginPlugins, type MailConfiguration, type OidcProvider } from "./login-methods.js";
import { SIGN_IN_PATH } from "./sign-in-page.js";
import { hashPassword, verifyPassword } from "./password-hash.js";

export interface InstanceSettingsInput {
  readonly store: AccountStore;
  readonly cookiePrefix: string;
  readonly advertisedOrigin?: string;
  readonly signup: "invite" | "open";
  readonly mail?: MailConfiguration;
  readonly oidc?: readonly OidcProvider[];
  /** One level-and-message line. Never a file. */
  readonly writeLine: (line: string) => void;
}

/**
 * What runs ahead of the library's handlers, after its origin check and limiter. The body here has
 * not been validated: the handler validates it next, so a field of the wrong type passes through
 * for the handler's own 400.
 */
function beforeRoutes(store: AccountStore, signup: "invite" | "open") {
  return createAuthMiddleware(async (ctx) => {
    const body = (ctx.body ?? {}) as Record<string, unknown>;
    if (ctx.path === "/sign-up/email") {
      // Before the library, so the refusal is the same whether or not the address has an account.
      // FILE / COMMENT: in `open` mode the library's 422 for a duplicate still tells an anonymous
      // caller the address exists; open sign-up is that disclosure's price.
      if (typeof body.email === "string") admitSignUp(store, signup, body.email);
      return undefined;
    }
    if (ctx.path === "/email-otp/send-verification-otp") {
      if (typeof body.type !== "string" || typeof body.email !== "string") return undefined;
      if (body.type !== "sign-in") {
        throw new APIError("BAD_REQUEST", {
          code: "OTP_TYPE_NOT_ADMITTED",
          message: "Only sign-in codes can be requested.",
        });
      }
      // The same answer as a code that left, and no code is stored. FILE / COMMENT: the time a real
      // send takes, and KST_LOGIN_MAIL_FAILED during an outage, still separate the two for an attacker who can
      // measure them; answering first would leave a failed send unreported.
      return mayMailCode(store, signup, body.email) ? undefined : ctx.json({ success: true });
    }
    if (ctx.path === "/sign-in/social" && body.idToken !== undefined) {
      // That branch trusts a token the client brings: no state, a client-chosen nonce, and replay
      // until the token expires. Only the redirect flow signs in here.
      throw new APIError("BAD_REQUEST", {
        code: "ID_TOKEN_NOT_ADMITTED",
        message: "Sign in through the provider's redirect.",
      });
    }
    const checked = isSessionCheckedRoute(ctx.path);
    if (ctx.path !== "/sign-out" && !checked) return undefined;
    // Only once the signature holds, so a forged cookie is never looked up.
    const token = await ctx.getSignedCookie(
      ctx.context.authCookies.sessionToken.name,
      ctx.context.secret,
    );
    if (!token) return undefined;
    if (checked) {
      expectSessionAnswer(store, ctx.path, body, token);
      return undefined;
    }
    // `sign-out` deletes here because the library's handler swallows a failed delete and answers
    // success. The delete is SQL on the store's connection because `internalAdapter.deleteSession`
    // is no use here: it skips the delete without an error when its first read fails
    // (`deleteWithHooks`). A throw answers a fault with no cookie cleared; once the row is gone the
    // library's handler does the clearing, so cookie attributes stay its own. FILE / COMMENT: this
    // is outside `exclusive`, so it can join another request's open transaction, and that
    // transaction's rollback brings the session back; the library repeats the delete afterwards,
    // which narrows that to a rollback that lands after both.
    expectSignOut(store, token);
    store.deleteSession(token);
    return undefined;
  });
}

export function projectAuthOptions(input: InstanceSettingsInput): BetterAuthOptions {
  const mailOn = input.mail !== undefined;
  return {
    database: input.store.libraryDatabase as BetterAuthOptions["database"],
    secret: input.store.secret,
    basePath: AUTH_BASE_PATH,
    // No `baseURL`: the library derives it per request, which is what lets any admitted Host work.
    telemetry: { enabled: false },
    // An unexpected error rejects `auth.handler` for the wrapper to code. Without this the router
    // prints it, stack and all, with `console.error` and answers an empty 500. `APIError`s, the
    // library's ordinary refusals, still answer as responses.
    // `errorURL`: where the OIDC callback redirects a failure. The library's default is `/error`,
    // which is not an allowlisted route.
    onAPIError: { throw: true, errorURL: SIGN_IN_PATH },
    logger: {
      // `level` stays unset: at "error", "warn" or "debug" the library also prints each refusal's
      // message to the console through its own logger (`api/index.mjs` onError). Args are dropped
      // because they carry raw errors and request detail. Warnings are configuration advice about
      // settings fixed here, such as the unset `baseURL`.
      log(level, message) {
        if (level === "error") input.writeLine(`auth ${level}: ${message}`);
      },
    },
    emailAndPassword: {
      enabled: true,
      // FILE / COMMENT: `sign-up/email` hashes inside its transaction, so with passwords only it holds
      // the one connection across the hash (about 100 ms), and other requests queue behind it.
      password: { hash: hashPassword, verify: verifyPassword },
      // A guard only: with mail on no reachable route makes an unverified account. It refuses a
      // password for one a mail-off run left behind, whose owner proves the address by code.
      requireEmailVerification: mailOn,
    },
    plugins: loginPlugins(input.mail, input.oidc ?? []),
    databaseHooks: databaseHooks(input.store, input.signup, mailOn),
    session: { cookieCache: { enabled: false } },
    account: {
      encryptOAuthTokens: true,
      // Implicit linking stays, for an email the provider says it verified on a local account that
      // is verified too (`requireLocalEmailVerified` defaults true). A provider identity with an
      // unverified email on an existing account answers `account_not_linked`.
      accountLinking: { trustedProviders: [] },
    },
    rateLimit: { enabled: true, storage: "memory" },
    hooks: { before: beforeRoutes(input.store, input.signup) },
    advanced: {
      // Never `NODE_ENV`: its default marks cookies `Secure` in production, and a browser then
      // drops them on a LAN address over HTTP, which reads as a silent login failure.
      useSecureCookies: input.advertisedOrigin?.startsWith("https:") ?? false,
      cookiePrefix: input.cookiePrefix,
      // Its default turns the check off whenever `NODE_ENV` is `test` or `TEST` is set.
      disableOriginCheck: false,
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
    },
  };
}
