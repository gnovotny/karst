/**
 * Accounts on for a brief that sets `accounts: true` (`docs/specs/accounts.md`). The project's
 * `karst.config.json` gets `auth.enabled: true` before `karst start`. With auth on, the gateway
 * holds the conversation, history and question routes for a signed-in account and serves Helm only
 * to an author's or admin's document, so the harness redeems the admin link `karst start` prints
 * and signs up as the project's admin. Its requests and the turn's page carry that session; the
 * audit's fresh contexts do not, so the audit reads the app as a signed-out visitor.
 */
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** `karst start`'s line while no admin exists (`packages/cli/src/project/commands.ts`). */
const ADMIN_LINK = /^admin link: (\S+)$/gmu;
const SIGN_UP = "/__karst/auth/sign-up/email";
const ADMIN_LINK_WAIT_MS = 30_000;
const COMMAND_TIMEOUT_MS = 30_000;

/** Sets `auth.enabled: true` in the project's `karst.config.json`, keeping its other keys. */
export async function enableAccounts(project) {
  const path = join(project, "karst.config.json");
  const config = JSON.parse(await readFile(path, "utf8"));
  config.auth = { ...config.auth, enabled: true };
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`);
}

/** The last admin link in `log`, `karst start`'s output, or undefined. */
export function adminLinkIn(log) {
  return [...log.matchAll(ADMIN_LINK)].at(-1)?.[1];
}

/** Waits for `karst start` to print its admin link into the service log at `logPath`. */
export async function waitForAdminLink(
  logPath,
  { signal, timeoutMs = ADMIN_LINK_WAIT_MS, pollMs = 250 } = {},
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    signal?.throwIfAborted();
    const link = adminLinkIn(await readFile(logPath, "utf8").catch(() => ""));
    if (link !== undefined) return link;
    if (Date.now() >= deadline) {
      throw new Error(`the service printed no admin link within ${String(timeoutMs)} ms`);
    }
    await new Promise((done) => setTimeout(done, pollMs));
  }
}

/** The cookies a response sets, into `jar` (name to value); a cleared one leaves it. */
function takeCookies(response, jar) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...attributes] = line.split(";");
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    const cleared =
      value === "" || attributes.some((attribute) => /^\s*max-age=0\s*$/iu.test(attribute));
    if (cleared) jar.delete(name);
    else jar.set(name, value);
  }
}

/** A `cookie` header of `cookies`, each `{name, value}`. */
export const cookieHeader = (cookies) =>
  cookies.map(({ name, value }) => `${name}=${value}`).join("; ");

/**
 * Redeems `link`, an admin link, on the project at `baseUrl` and signs up its first admin, as the
 * sign-in page does: the link's GET sets the invite cookie, and `sign-up/email` with it claims the
 * admin role. Returns the session's cookies as `{name, value}`.
 */
export async function signUpAdmin({ baseUrl, link, fetchImpl = fetch }) {
  const printed = new URL(link);
  // The link names the address the service printed; the harness reaches it at `baseUrl`.
  const redeem = new URL(`${printed.pathname}${printed.search}`, baseUrl);
  const jar = new Map();
  const invited = await fetchImpl(redeem, {
    redirect: "manual",
    signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS),
  });
  takeCookies(invited, jar);
  await invited.body?.cancel();
  if (invited.status !== 303 || jar.size === 0) {
    throw new Error(`the admin link answered ${String(invited.status)} with no invite cookie`);
  }
  const signedUp = await fetchImpl(new URL(SIGN_UP, baseUrl), {
    method: "POST",
    signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS),
    headers: {
      origin: new URL(baseUrl).origin,
      "content-type": "application/json",
      cookie: cookieHeader([...jar].map(([name, value]) => ({ name, value }))),
    },
    body: JSON.stringify({
      email: "admin@example.com",
      password: randomBytes(18).toString("base64url"),
      name: "Live brief",
    }),
  });
  takeCookies(signedUp, jar);
  const text = await signedUp.text();
  const cookies = [...jar].map(([name, value]) => ({ name, value }));
  if (!signedUp.ok || !cookies.some(({ name }) => name.endsWith(".session_token"))) {
    throw new Error(
      signedUp.ok
        ? "the admin sign-up answered with no session cookie"
        : `the admin sign-up answered ${String(signedUp.status)}: ${text.slice(0, 500)}`,
    );
  }
  return cookies;
}

/** `fetchImpl` with `cookies` on every request, as a signed-in page's requests carry them. */
export function withCookies(fetchImpl, cookies) {
  const cookie = cookieHeader(cookies);
  return (input, init = {}) => fetchImpl(input, { ...init, headers: { ...init.headers, cookie } });
}
