// Invite tokens and the short-lived cookie that holds one between the link and the sign-up. The
// store sees only the hash, so reading the database yields no usable link.

const TOKEN_BYTES = 32;
const COOKIE_MAX_AGE_SECONDS = 900;
/** Long enough for an operator to act on a printed link; a stale one needs a restart to reissue. */
export const ADMIN_LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** The answer to a new invite's path and query: `issueAdminLink`'s form, and sent only this once. */
export const invitePath = (signInPath: string, token: string) => `${signInPath}?invite=${token}`;

export function newInviteToken(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(TOKEN_BYTES));
  return Buffer.from(bytes).toString("base64url");
}

export async function inviteTokenHash(token: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Buffer.from(digest).toString("hex");
}

export interface InviteCookie {
  /** The `Set-Cookie` line holding `token`. */
  set(token: string): string;
  /** The `Set-Cookie` line removing it. */
  readonly clear: string;
  read(cookieHeader: string | null): string | undefined;
}

/**
 * `SameSite=Lax`, because an OIDC callback is a cross-site top-level GET and `Strict` would lose
 * the cookie on it. `Path=/__karst` keeps it off application requests.
 */
export function inviteCookie(cookiePrefix: string, secure: boolean): InviteCookie {
  const name = `${cookiePrefix}.invite`;
  const attributes = `; HttpOnly; Path=/__karst; SameSite=Lax${secure ? "; Secure" : ""}`;
  return Object.freeze({
    set: (token: string) => `${name}=${token}; Max-Age=${COOKIE_MAX_AGE_SECONDS}${attributes}`,
    clear: `${name}=; Max-Age=0${attributes}`,
    read(cookieHeader: string | null) {
      for (const pair of cookieHeader?.split(";") ?? []) {
        const separator = pair.indexOf("=");
        if (separator !== -1 && pair.slice(0, separator).trim() === name) {
          const value = pair.slice(separator + 1).trim();
          return value === "" ? undefined : value;
        }
      }
      return undefined;
    },
  });
}
