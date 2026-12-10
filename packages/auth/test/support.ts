// Shared request helpers. The limiter's memory store is one module-level map (library behaviour),
// so a test that is not about limiting takes a fresh client address per request.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ProjectAuth } from "../src/index.js";
import { projectCookiePrefix } from "../src/account-store.js";

export const PASSWORD = "correct horse battery staple";

let lastAddressOctet = 0;
/** A client address no other request in this process has used. */
export function freshClient(): { readonly remoteAddress: string } {
  lastAddressOctet += 1;
  const high = Math.floor(lastAddressOctet / 250);
  return { remoteAddress: `10.20.${high}.${(lastAddressOctet % 250) + 1}` };
}

/** The cookie prefix of an already opened store. */
export function storeCookiePrefix(stateDirectory: string): Promise<string> {
  return projectCookiePrefix(readFileSync(join(stateDirectory, "secret"), "utf8"));
}

export function temporaryDirectory(): { readonly path: string; remove(): void } {
  const path = mkdtempSync(join(tmpdir(), "karst-auth-"));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

export interface CallOptions {
  readonly origin?: string;
  readonly method?: string;
  readonly body?: unknown;
  readonly cookie?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly client?: { readonly remoteAddress?: string };
}

/** Builds the request as the gateway does: its URL and `Host` agree with the served origin. */
export function authRequest(path: string, options: CallOptions = {}): Request {
  const origin = options.origin ?? "http://127.0.0.1:4173";
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const headers = new Headers(options.headers);
  headers.set("host", new URL(origin).host);
  if (method !== "GET") headers.set("origin", origin);
  if (options.cookie !== undefined) headers.set("cookie", options.cookie);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  return new Request(`${origin}/__karst/auth${path}`, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

export function call(auth: ProjectAuth, path: string, options: CallOptions = {}) {
  return auth.handle(authRequest(path, options), options.client ?? freshClient());
}

/** `name=value` of the response's session cookie, ready for a `cookie` header. */
export function sessionCookie(response: Response): string {
  const line = response.headers.getSetCookie().find((cookie) => cookie.includes(".session_token="));
  if (line === undefined) throw new Error(`no session cookie (status ${response.status})`);
  return line.split(";", 1)[0]!;
}

/** `name=value` of the invite cookie that opening a live admin link sets. */
export async function openAdminLink(
  auth: ProjectAuth,
  link: string,
  origin = "http://127.0.0.1:4173",
): Promise<string> {
  const response = await auth.handle(
    new Request(`${origin}${link}`, { headers: { host: new URL(origin).host } }),
    freshClient(),
  );
  const line = response.headers.getSetCookie().find((cookie) => cookie.includes(".invite="));
  if (response.status !== 303 || line === undefined) {
    throw new Error(`admin link answered ${response.status}`);
  }
  return line.split(";", 1)[0]!;
}

/**
 * With no admin every sign-up refuses, so a test about anything else claims the admin link first.
 * The admin signs out, so the only sessions a test counts are its own.
 */
export async function seedAdmin(
  auth: ProjectAuth,
  email = "admin@example.test",
  origin?: string,
): Promise<void> {
  const link = await auth.issueAdminLink();
  if (link === null) throw new Error("this project already has an admin");
  const invite = await openAdminLink(auth, link, origin);
  const scope = origin === undefined ? {} : { origin };
  const response = await call(auth, "/sign-up/email", {
    ...scope,
    cookie: invite,
    body: { email, password: PASSWORD, name: email },
  });
  const cookie = sessionCookie(response);
  const signedOut = await call(auth, "/sign-out", { ...scope, body: {}, cookie });
  if (signedOut.status !== 200) throw new Error(`admin sign-out answered ${signedOut.status}`);
}

/** Asks for a code and signs in with it: how an account starts with mail on. */
export async function codeSignIn(
  auth: ProjectAuth,
  email: string,
  readCode: () => string,
  options: CallOptions = {},
): Promise<Response> {
  const sent = await call(auth, "/email-otp/send-verification-otp", {
    ...options,
    body: { email, type: "sign-in" },
  });
  if (sent.status !== 200) throw new Error(`send answered ${sent.status}`);
  return call(auth, "/sign-in/email-otp", {
    ...options,
    body: { email, otp: readCode(), name: email },
  });
}

/** `seedAdmin` with mail on, where `sign-up/email` is not a route. */
export async function seedAdminByCode(
  auth: ProjectAuth,
  readCode: () => string,
  email = "admin@example.test",
): Promise<void> {
  const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
  const cookie = sessionCookie(await codeSignIn(auth, email, readCode, { cookie: invite }));
  const signedOut = await call(auth, "/sign-out", { body: {}, cookie });
  if (signedOut.status !== 200) throw new Error(`admin sign-out answered ${signedOut.status}`);
}

/** The code in the last line of a console mail's terminal output. */
export function lastConsoleCode(lines: readonly string[]): string {
  const match = /: (\d{6})$/u.exec(lines.at(-1) ?? "");
  if (match === null) throw new Error(`no code in ${lines.at(-1)}`);
  return match[1]!;
}

/** With mail on: no unverified account exists, and every credential belongs to a verified user. */
export function unverifiedIdentities(directory: string): {
  readonly users: unknown;
  readonly accounts: unknown;
} {
  return {
    users: storeRows(directory, `SELECT count(*) AS n FROM "user" WHERE emailVerified = 0`)[0]!.n,
    accounts: storeRows(
      directory,
      `SELECT count(*) AS n FROM account a LEFT JOIN "user" u ON u.id = a.userId
         WHERE u.id IS NULL OR u.emailVerified = 0`,
    )[0]!.n,
  };
}

export const NO_UNVERIFIED = { users: 0, accounts: 0 } as const;

/** A browser's cookies across several requests: the response's `Set-Cookie` lines applied in order. */
export class CookieJar {
  readonly #cookies = new Map<string, string>();

  constructor(...pairs: readonly string[]) {
    for (const pair of pairs) this.#store(pair);
  }

  #store(pair: string) {
    const separator = pair.indexOf("=");
    const value = pair.slice(separator + 1);
    if (value === "") this.#cookies.delete(pair.slice(0, separator));
    else this.#cookies.set(pair.slice(0, separator), value);
  }

  take(response: Response): this {
    for (const line of response.headers.getSetCookie()) {
      this.#store(line.split(";", 1)[0]!);
    }
    return this;
  }

  add(pair: string): void {
    this.#store(pair);
  }

  has(fragment: string): boolean {
    return [...this.#cookies.keys()].some((name) => name.includes(fragment));
  }

  get header(): string {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
}

/** Whether a response hands the browser a session: a session cookie with a value. */
export function setsSession(response: Response): boolean {
  return response.headers
    .getSetCookie()
    .some((line) => /\.session_token=[^;]/u.test(line.split(";", 1)[0]!));
}

/** Reads through a second connection, so an assertion sees only what the store really committed. */
export function storeRows(
  directory: string,
  sql: string,
  ...params: readonly string[]
): Record<string, unknown>[] {
  const database = new DatabaseSync(join(directory, "accounts.sqlite"), { readOnly: true });
  try {
    return database.prepare(sql).all(...params) as Record<string, unknown>[];
  } finally {
    database.close();
  }
}

/** Everything SQLite has on disk for this store, to search for a value that must not be at rest. */
export function storeBytes(directory: string): string {
  return ["accounts.sqlite", "accounts.sqlite-wal", "accounts.sqlite-shm"]
    .map((file) => join(directory, file))
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file).toString("latin1"))
    .join("\n");
}

export async function signUp(
  auth: ProjectAuth,
  email: string,
  options: CallOptions = {},
): Promise<string> {
  const response = await call(auth, "/sign-up/email", {
    ...options,
    body: { email, password: PASSWORD, name: email },
  });
  if (response.status !== 200) throw new Error(`sign-up answered ${response.status}`);
  return sessionCookie(response);
}

export async function sessionUser(
  auth: ProjectAuth,
  cookie: string,
  options: CallOptions = {},
): Promise<string | null> {
  const response = await call(auth, "/get-session", { ...options, cookie });
  if (response.status !== 200) throw new Error(`get-session answered ${response.status}`);
  const body = (await response.json()) as { user: { email: string } } | null;
  return body === null ? null : body.user.email;
}
