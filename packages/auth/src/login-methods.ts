// The configured login methods beyond passwords: email codes and OIDC providers.
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint, setPassword } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { queueLoginMail } from "./admission.js";
import { terminalLine } from "./terminal-line.js";

export type MailConfiguration =
  | "console"
  | {
      readonly host: string;
      readonly port: number;
      readonly from: string;
      readonly user?: string;
      readonly password?: string;
    };

export interface OidcProvider {
  readonly id: string;
  readonly discoveryUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface LoginMail {
  readonly email: string;
  readonly otp: string;
  readonly type: string;
}

export type MailDelivery = (mail: LoginMail) => Promise<void>;

const SMTP_TIMEOUT_MS = 10_000;
const SMTP_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/**
 * The library's `setPassword` is server-only, so this is its route. An endpoint of the library's own
 * router, rather than a call from `handle`, so the origin check and limiter cover it as they cover
 * the rest. The library's rules stay its own: a session, the length bounds, and a refusal when the
 * account already has a password. That check and its insert are not atomic and hash in between, so
 * two parallel calls would both answer 200 with only one password working; hence one at a time.
 */
function setPasswordPlugin(): BetterAuthPlugin {
  let last: Promise<unknown> = Promise.resolve();
  return {
    id: "karst-set-password",
    endpoints: {
      karstSetPassword: createAuthEndpoint("/set-password", { method: "POST" }, (ctx) => {
        const turn = last.then(() =>
          setPassword({ ...ctx, asResponse: false, returnHeaders: false, returnStatus: false }),
        );
        last = turn.catch(() => undefined);
        return turn;
      }),
    },
  };
}

/**
 * Without mail, no `emailOTP` at all: its sign-in deletes an unverified account's password once a
 * code proves the address (`revokeUnprovenAccountAccess`), and every password account is unverified
 * when nothing can verify it. With mail on it is how an account starts; `user.create.before` is what
 * refuses an unverified identity, so no provider sets `requireEmailVerification`.
 */
export function loginPlugins(
  mail: MailConfiguration | undefined,
  oidc: readonly OidcProvider[],
): BetterAuthPlugin[] {
  const plugins: BetterAuthPlugin[] = [];
  if (mail !== undefined) {
    plugins.push(
      emailOTP({
        storeOTP: "hashed",
        sendVerificationOTP: async ({ email, otp, type }) => queueLoginMail({ email, otp, type }),
      }),
      setPasswordPlugin(),
    );
  }
  if (oidc.length > 0) {
    plugins.push(
      genericOAuth({
        config: oidc.map(({ id, discoveryUrl, clientId, clientSecret }) => ({
          providerId: id,
          discoveryUrl,
          clientId,
          clientSecret,
          pkce: true,
          scopes: ["openid", "email", "profile"],
          // Only a real `true`. The library tests truthiness, so a provider's `"false"` as a string
          // would otherwise link onto the account that owns that address.
          mapProfileToUser: (profile) => ({ emailVerified: profile.email_verified === true }),
        })),
      }),
    );
  }
  return plugins;
}

/**
 * `console` writes to the operator's terminal only; a code never reaches a log file. The line is
 * built here, not cut by the terminal sink, so a long address cannot truncate the code off it. The
 * address is the client's text.
 */
export async function openMailDelivery(
  mail: MailConfiguration,
  writeTerminal: (line: string) => void,
  timeoutMs = SMTP_TIMEOUT_MS,
): Promise<MailDelivery> {
  if (mail === "console") {
    return async ({ email, otp, type }) =>
      writeTerminal(`auth mail: ${type} code for ${terminalLine(email)}: ${otp}`);
  }
  const { default: nodemailer } = await import("nodemailer");
  const transport = nodemailer.createTransport({
    host: mail.host,
    port: mail.port,
    // A server off this machine that offers no TLS is a failed send, not credentials and codes in
    // clear.
    requireTLS: !SMTP_LOOPBACK_HOSTS.has(mail.host),
    // The caller waits on this send, so a silent server is a quick KST_LOGIN_MAIL_FAILED.
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
    ...(mail.user === undefined ? {} : { auth: { user: mail.user, pass: mail.password ?? "" } }),
  });
  return async ({ email, otp }) => {
    await transport.sendMail({
      from: mail.from,
      to: email,
      subject: "Your sign-in code",
      text: `Your sign-in code is ${otp}. It expires in 5 minutes.`,
    });
  };
}
