// The admission chokepoints and the admin link, through `handle`, against a real store.
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openAccountStore, type AccountStore, type InviteClaim } from "../src/account-store.js";
import {
  ACCOUNT_EMAIL_MAX_LENGTH,
  ACCOUNT_NAME_MAX_LENGTH,
  ADMISSION_REFUSALS,
} from "../src/diagnostics.js";
import { inviteCookie, inviteTokenHash, newInviteToken } from "../src/invite.js";
import { openProjectAuth, type ProjectAuth, type ProjectAuthOptions } from "../src/index.js";
import { createProjectAuth } from "../src/project-auth.js";
import {
  call,
  codeSignIn,
  CookieJar,
  freshClient,
  lastConsoleCode,
  NO_UNVERIFIED,
  openAdminLink,
  PASSWORD,
  seedAdmin,
  seedAdminByCode,
  sessionCookie,
  sessionUser,
  setsSession,
  storeBytes,
  storeCookiePrefix,
  storeRows,
  temporaryDirectory,
  unverifiedIdentities,
} from "./support.js";
import { startOidcStub, type OidcStub } from "./stubs/oidc-stub.js";

let root: ReturnType<typeof temporaryDirectory>;
let opened: ProjectAuth[];
const stateDirectory = () => `${root.path}/auth`;
const rows = (sql: string, ...params: string[]) => storeRows(stateDirectory(), sql, ...params);

beforeEach(() => {
  root = temporaryDirectory();
  opened = [];
});
afterEach(() => {
  for (const auth of opened) auth.close();
  root.remove();
});

const baseOptions = (): ProjectAuthOptions => ({
  stateDirectory: stateDirectory(),
  signup: "invite",
  writeTerminal: () => {},
});

async function open(overrides: Partial<ProjectAuthOptions> = {}): Promise<ProjectAuth> {
  const auth = await openProjectAuth({ ...baseOptions(), ...overrides });
  opened.push(auth);
  return auth;
}

/** An instance whose store reports each claim, without changing what any claim does. */
async function openObserved(overrides: Partial<ProjectAuthOptions> = {}) {
  const options = { ...baseOptions(), ...overrides };
  (await openProjectAuth(options)).close();
  const store: AccountStore = openAccountStore(options.stateDirectory);
  const claims: { readonly claim: InviteClaim; readonly won: boolean }[] = [];
  const auth = await createProjectAuth(
    {
      ...store,
      claimInvite(claim) {
        const won = store.claimInvite(claim);
        claims.push({ claim, won });
        return won;
      },
    },
    options,
  );
  opened.push(auth);
  return { auth, claims, store };
}

/** An instance whose first claim throws, as a store fault at that moment does, and the link it holds. */
async function openFaultedClaim(overrides: Partial<ProjectAuthOptions> = {}) {
  const options = { ...baseOptions(), ...overrides };
  (await openProjectAuth(options)).close();
  const store: AccountStore = openAccountStore(options.stateDirectory);
  let faulted = false;
  const auth = await createProjectAuth(
    {
      ...store,
      claimInvite(claim) {
        if (!faulted) {
          faulted = true;
          throw new Error("store fault at the claim");
        }
        return store.claimInvite(claim);
      },
    },
    options,
  );
  opened.push(auth);
  return { auth, invite: await openAdminLink(auth, (await auth.issueAdminLink())!) };
}

const signUpBody = (email: string) => ({ email, password: PASSWORD, name: email });
const signUp = (auth: ProjectAuth, email: string, cookie?: string) =>
  call(auth, "/sign-up/email", {
    body: signUpBody(email),
    ...(cookie === undefined ? {} : { cookie }),
  });
const signIn = (auth: ProjectAuth, email: string, cookie?: string) =>
  call(auth, "/sign-in/email", {
    body: { email, password: PASSWORD },
    ...(cookie === undefined ? {} : { cookie }),
  });

/** A dead `?invite=`: the page itself, so the visitor still has a way to sign in. */
async function expectRefusedPage(response: Response): Promise<void> {
  expect(response.status).toBe(400);
  expect(response.headers.get("content-type")).toMatch(/^text\/html/u);
  expect(await response.text()).toContain("KST_INVITE_LINK_INVALID");
}

const openPage = (auth: ProjectAuth, pathAndQuery: string, method = "GET") =>
  auth.handle(
    new Request(`http://127.0.0.1:4173${pathAndQuery}`, {
      method,
      headers: { host: "127.0.0.1:4173" },
    }),
    freshClient(),
  );

async function expectRefused(response: Response, code: string, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(setsSession(response)).toBe(false);
  expect(await response.json()).toMatchObject({ code, fault: "user" });
}

const roleOf = (email: string) =>
  rows(
    `SELECT role FROM platform_role WHERE user_id = (SELECT id FROM "user" WHERE email = ?)`,
    email,
  ).at(0)?.role ?? null;
/** A valid address exactly `length` UTF-16 code units long. */
const emailOfLength = (length: number) => {
  const domain = "@example.test";
  return `${"a".repeat(length - domain.length)}${domain}`;
};

const userEmails = () => rows(`SELECT email FROM "user" ORDER BY email`).map((row) => row.email);

/** An invite row written beside the running instance, and the cookie that holds it. */
async function plantInvite(invite: {
  readonly role: "admin" | "author" | null;
  readonly email?: string;
  readonly expiresAt?: number;
  readonly usedAt?: number;
}): Promise<{ cookie: string; hash: string }> {
  const token = newInviteToken();
  const hash = await inviteTokenHash(token);
  const database = new DatabaseSync(`${stateDirectory()}/accounts.sqlite`);
  database
    .prepare(
      "INSERT INTO invite (token_hash, id, email, role, expires_at, used_at, created_at) VALUES (?1, ?1, ?, ?, ?, ?, ?)",
    )
    .run(
      hash,
      invite.email ?? null,
      invite.role,
      invite.expiresAt ?? Date.now() + 60_000,
      invite.usedAt ?? null,
      Date.now(),
    );
  database.close();
  const cookies = inviteCookie(await storeCookiePrefix(stateDirectory()), false);
  return { cookie: cookies.set(token).split(";", 1)[0]!, hash };
}

const usedAt = (hash: string) =>
  rows("SELECT used_at FROM invite WHERE token_hash = ?", hash).at(0)?.used_at;

describe("issueAdminLink", () => {
  it("issues a fresh link while no admin exists, and invalidates the last", async () => {
    const auth = await open();
    const first = await auth.issueAdminLink();
    const second = await auth.issueAdminLink();
    expect(first).toMatch(/^\/__karst\/sign-in\?invite=[A-Za-z0-9_-]{43}$/u);
    expect(second).not.toBe(first);
    expect(rows("SELECT role, email, used_at FROM invite")).toEqual([
      { role: "admin", email: null, used_at: null },
    ]);

    await expectRefusedPage(await openPage(auth, first!));
    expect((await openPage(auth, second!)).status).toBe(303);
  });

  it("stores the hash and never the token: it appears nowhere in the store's files", async () => {
    const auth = await open();
    const link = await auth.issueAdminLink();
    const token = new URL(link!, "http://x").searchParams.get("invite")!;
    expect(storeBytes(stateDirectory())).not.toContain(token);
    expect(rows("SELECT token_hash FROM invite")).toEqual([
      { token_hash: await inviteTokenHash(token) },
    ]);
  });

  it("expires in 24 hours", async () => {
    const auth = await open();
    const before = Date.now();
    await auth.issueAdminLink();
    const expiresAt = rows("SELECT expires_at FROM invite").at(0)?.expires_at as number;
    expect(expiresAt - before).toBeGreaterThanOrEqual(86_400_000);
    expect(expiresAt - before).toBeLessThan(86_460_000);
  });

  it("answers null once an admin exists, changing nothing", async () => {
    const auth = await open();
    await seedAdmin(auth);
    const before = rows("SELECT * FROM invite");
    expect(await auth.issueAdminLink()).toBeNull();
    expect(rows("SELECT * FROM invite")).toEqual(before);
    expect(roleOf("admin@example.test")).toBe("admin");
  });

  it("refuses a stale link's cookie at sign-up, once a newer link replaced it", async () => {
    const auth = await open();
    const stale = await openAdminLink(auth, (await auth.issueAdminLink())!);
    await auth.issueAdminLink();
    const refused = await signUp(auth, "late@example.test", stale);
    expect(refused.headers.getSetCookie().join()).toContain(".invite=; Max-Age=0");
    await expectRefused(refused, "KST_INVITE_LINK_INVALID", 400);
    expect(userEmails()).toEqual([]);
  });
});

describe("the admin link at /__karst/sign-in", () => {
  it("sets the cookie and redirects to the clean path, keeping other parameters", async () => {
    const auth = await open();
    const link = await auth.issueAdminLink();
    const token = new URL(link!, "http://x").searchParams.get("invite")!;

    const response = await openPage(auth, `${link}&return=%2Fapp`);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/__karst/sign-in?return=%2Fapp");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const [line] = response.headers.getSetCookie();
    const prefix = await storeCookiePrefix(stateDirectory());
    expect(line).toBe(
      `${prefix}.invite=${token}; Max-Age=900; HttpOnly; Path=/__karst; SameSite=Lax`,
    );
    expect((await openPage(auth, link!)).headers.get("location")).toBe("/__karst/sign-in");
  });

  it("marks the cookie Secure only with an https advertised origin", async () => {
    const auth = await open({ advertisedOrigin: "https://app.example" });
    const response = await openPage(auth, (await auth.issueAdminLink())!);
    expect(response.headers.getSetCookie()[0]).toMatch(/; Secure$/u);
  });

  it("answers the page with KST_INVITE_LINK_INVALID for an unknown token, setting no cookie", async () => {
    const auth = await open();
    const response = await openPage(auth, "/__karst/sign-in?invite=not-a-token");
    expect(response.headers.getSetCookie()).toEqual([]);
    await expectRefusedPage(response);
  });

  it("answers the page with no invite, and 404 to other methods", async () => {
    const auth = await open();
    const page = await openPage(auth, "/__karst/sign-in");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toMatch(/^text\/html/u);
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect((await openPage(auth, "/__karst/sign-in", method)).status, method).toBe(404);
    }
  });

  it("gives the page what it shows", async () => {
    const { signInMethods } = await import("../src/sign-in-page.js");
    expect(signInMethods(undefined, [])).toEqual({ emailCode: false, oidc: [] });
    expect(
      signInMethods("console", [
        { id: "corp", discoveryUrl: "http://x", clientId: "c", clientSecret: "s" },
      ]),
    ).toEqual({ emailCode: true, oidc: ["corp"] });
  });
});

describe("before an admin exists", () => {
  it.each(["invite", "open"] as const)(
    "refuses a visitor with KST_SIGN_UP_REFUSED under signup %s",
    async (signup) => {
      const auth = await open({ signup });
      await expectRefused(await signUp(auth, "visitor@example.test"), "KST_SIGN_UP_REFUSED", 403);
      expect(userEmails()).toEqual([]);
    },
  );

  it("admits the admin link, makes the admin, and clears the cookie", async () => {
    const auth = await open();
    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
    const response = await signUp(auth, "first@example.test", invite);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().join()).toContain(".invite=; Max-Age=0");
    expect(await sessionUser(auth, sessionCookie(response))).toBe("first@example.test");
    expect(roleOf("first@example.test")).toBe("admin");
    expect(rows("SELECT used_at FROM invite").at(0)?.used_at).toEqual(expect.any(Number));
  });

  it("refuses an invite that is not the admin's", async () => {
    const auth = await open();
    const { cookie } = await plantInvite({ role: "author" });
    await expectRefused(
      await signUp(auth, "author@example.test", cookie),
      "KST_SIGN_UP_REFUSED",
      403,
    );
    expect(userEmails()).toEqual([]);
  });

  it("makes an existing account the admin when they sign in holding the link", async () => {
    const auth = await open({ signup: "open" });
    // An account from before the admin: the state a deleted role row or an earlier claim leaves.
    await seedAdmin(auth, "was-admin@example.test");
    expect((await signUp(auth, "plain@example.test")).status).toBe(200);
    const database = new DatabaseSync(`${stateDirectory()}/accounts.sqlite`);
    database.exec("DELETE FROM platform_role");
    database.close();

    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
    const response = await signIn(auth, "plain@example.test", invite);
    expect(response.status).toBe(200);
    expect(roleOf("plain@example.test")).toBe("admin");
  });
});

describe("after an admin exists", () => {
  describe('signup: "invite"', () => {
    it("refuses without an invite", async () => {
      const auth = await open();
      await seedAdmin(auth);
      await expectRefused(await signUp(auth, "visitor@example.test"), "KST_SIGN_UP_REFUSED", 403);
      expect(userEmails()).toEqual(["admin@example.test"]);
    });

    it.each([
      ["used", { usedAt: 1 }],
      ["expired", { expiresAt: 1 }],
    ] as const)("refuses a %s invite with KST_INVITE_LINK_INVALID", async (_name, state) => {
      const auth = await open();
      await seedAdmin(auth);
      const { cookie } = await plantInvite({ role: null, ...state });
      await expectRefused(
        await signUp(auth, "late@example.test", cookie),
        "KST_INVITE_LINK_INVALID",
        400,
      );
      expect(userEmails()).toEqual(["admin@example.test"]);
    });

    it("refuses a redeemed admin link", async () => {
      const auth = await open();
      const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
      expect((await signUp(auth, "admin@example.test", invite)).status).toBe(200);
      await expectRefused(
        await signUp(auth, "second@example.test", invite),
        "KST_INVITE_LINK_INVALID",
        400,
      );
      expect(userEmails()).toEqual(["admin@example.test"]);
    });

    it("refuses another email with KST_INVITE_LINK_INVALID, and leaves the invite usable", async () => {
      const auth = await open();
      await seedAdmin(auth);
      const { cookie, hash } = await plantInvite({ role: null, email: "Right@example.test" });
      await expectRefused(
        await signUp(auth, "wrong@example.test", cookie),
        "KST_INVITE_LINK_INVALID",
        400,
      );
      expect(usedAt(hash)).toBeNull();

      const admitted = await signUp(auth, "right@EXAMPLE.test", cookie);
      expect(admitted.status).toBe(200);
      expect(usedAt(hash)).toEqual(expect.any(Number));
    });

    it("admits a valid invite at its role", async () => {
      const auth = await open();
      await seedAdmin(auth);
      const { cookie } = await plantInvite({ role: "author" });
      expect((await signUp(auth, "author@example.test", cookie)).status).toBe(200);
      expect(roleOf("author@example.test")).toBe("author");
    });
  });

  describe('signup: "open"', () => {
    it("admits a visitor with no role, writing an admission and leaving no cookie to clear", async () => {
      const auth = await open({ signup: "open" });
      await seedAdmin(auth);
      const response = await signUp(auth, "plain@example.test");
      expect(response.status).toBe(200);
      expect(response.headers.getSetCookie().join()).not.toContain(".invite=");
      expect(rows("SELECT role FROM platform_role")).toEqual([{ role: "admin" }]);
      expect(rows("SELECT user_id FROM admitted_user")).toHaveLength(2);
    });

    it("applies a valid invite", async () => {
      const auth = await open({ signup: "open" });
      await seedAdmin(auth);
      const { cookie, hash } = await plantInvite({ role: "author" });
      expect((await signUp(auth, "author@example.test", cookie)).status).toBe(200);
      expect(roleOf("author@example.test")).toBe("author");
      expect(usedAt(hash)).toEqual(expect.any(Number));
    });

    it("admits past a dead invite with no role, and clears the cookie", async () => {
      const auth = await open({ signup: "open" });
      await seedAdmin(auth);
      const { cookie } = await plantInvite({ role: "author", expiresAt: 1 });
      const response = await signUp(auth, "plain@example.test", cookie);
      expect(response.status).toBe(200);
      expect(response.headers.getSetCookie().join()).toContain(".invite=; Max-Age=0");
      expect(roleOf("plain@example.test")).toBe(null);
    });
  });
});

describe("consuming an invite on an account that already exists", () => {
  it("never lowers a role, and still uses the invite", async () => {
    const auth = await open();
    await seedAdmin(auth);
    const { cookie, hash } = await plantInvite({ role: null });
    expect((await signIn(auth, "admin@example.test", cookie)).status).toBe(200);
    expect(roleOf("admin@example.test")).toBe("admin");
    expect(usedAt(hash)).toEqual(expect.any(Number));
  });

  it("raises a role", async () => {
    const auth = await open({ signup: "open" });
    await seedAdmin(auth);
    expect((await signUp(auth, "plain@example.test")).status).toBe(200);
    const { cookie } = await plantInvite({ role: "author" });
    expect((await signIn(auth, "plain@example.test", cookie)).status).toBe(200);
    expect(roleOf("plain@example.test")).toBe("author");
  });

  it.each([
    ["used", { usedAt: 1 }],
    ["expired", { expiresAt: 1 }],
    ["for another email", { email: "other@example.test" }],
  ] as const)(
    "revokes only this request's session for an invite that is %s",
    async (_name, state) => {
      const auth = await open({ signup: "open" });
      await seedAdmin(auth);
      const { cookie: joined } = await plantInvite({ role: null });
      const plain = sessionCookie(await signUp(auth, "plain@example.test", joined));
      const sessionsBefore = rows("SELECT token FROM session");
      const { cookie } = await plantInvite({ role: "author", ...state });

      const response = await signIn(auth, "plain@example.test", cookie);
      const cleared = response.headers.getSetCookie().join();
      expect(cleared).toMatch(/\.session_token=; Max-Age=0/u);
      expect(cleared).toContain(".invite=; Max-Age=0");
      await expectRefused(response, "KST_INVITE_LINK_INVALID", 400);

      expect(rows("SELECT token FROM session")).toEqual(sessionsBefore);
      expect(await sessionUser(auth, plain)).toBe("plain@example.test");
      expect(userEmails()).toContain("plain@example.test");
      expect(roleOf("plain@example.test")).toBe(null);
    },
  );

  it("in open mode, tells an account their invite is dead and clears it, so the next sign-in works", async () => {
    const auth = await open({ signup: "open" });
    await seedAdmin(auth);
    expect((await signUp(auth, "plain@example.test")).status).toBe(200);
    const { cookie } = await plantInvite({ role: "author", expiresAt: 1 });
    const response = await signIn(auth, "plain@example.test", cookie);
    expect(response.headers.getSetCookie().join()).toContain(".invite=; Max-Age=0");
    await expectRefused(response, "KST_INVITE_LINK_INVALID", 400);
    expect((await signIn(auth, "plain@example.test")).status).toBe(200);
    expect(roleOf("plain@example.test")).toBe(null);
  });

  it("does not touch the invite on a request that makes no session", async () => {
    const auth = await open({ signup: "open" });
    await seedAdmin(auth);
    const plain = sessionCookie(await signUp(auth, "plain@example.test"));
    const { cookie, hash } = await plantInvite({ role: "author" });
    const combined = `${plain}; ${cookie}`;
    expect(await sessionUser(auth, combined)).toBe("plain@example.test");
    const wrong = await call(auth, "/sign-in/email", {
      cookie,
      body: { email: "plain@example.test", password: "wrong password here" },
    });
    expect(wrong.status).toBe(401);
    expect(usedAt(hash)).toBeNull();
    expect(roleOf("plain@example.test")).toBe(null);
  });
});

describe("with mail on", () => {
  const send = (auth: ProjectAuth, email: string, type = "sign-in", cookie?: string) =>
    call(auth, "/email-otp/send-verification-otp", {
      body: { email, type },
      ...(cookie === undefined ? {} : { cookie }),
    });

  /** An instance with mail on, and what its terminal showed. */
  async function withConsoleMail(overrides: Partial<ProjectAuthOptions> = {}) {
    const lines: string[] = [];
    const auth = await open({
      mail: "console",
      writeTerminal: (line) => lines.push(line),
      ...overrides,
    });
    return { auth, lines, readCode: () => lastConsoleCode(lines) };
  }

  const codesMailed = (lines: readonly string[]) =>
    lines.filter((line) => line.startsWith("auth mail:")).length;

  it("gives the admin link to whoever proves an address, and a mistyped one leaves nothing", async () => {
    const { auth, readCode } = await withConsoleMail();
    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);

    // Sent to a mistyped address, and never redeemed: no account, and the link still good.
    expect((await send(auth, "typo@example.test", "sign-in", invite)).status).toBe(200);
    expect(userEmails()).toEqual([]);
    expect(rows("SELECT used_at FROM invite")).toEqual([{ used_at: null }]);

    const signedIn = await codeSignIn(auth, "right@example.test", readCode, { cookie: invite });
    expect(signedIn.status).toBe(200);
    expect(await sessionUser(auth, sessionCookie(signedIn))).toBe("right@example.test");
    expect(roleOf("right@example.test")).toBe("admin");
    expect(userEmails()).toEqual(["right@example.test"]);
    expect(unverifiedIdentities(stateDirectory())).toEqual(NO_UNVERIFIED);
  });

  it("answers a bad code with no account, no session, and the invite unused", async () => {
    const { auth } = await withConsoleMail();
    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
    expect((await send(auth, "admin@example.test", "sign-in", invite)).status).toBe(200);
    const wrong = await call(auth, "/sign-in/email-otp", {
      cookie: invite,
      body: { email: "admin@example.test", otp: "000000" },
    });
    expect(wrong.status).toBe(400);
    expect(setsSession(wrong)).toBe(false);
    expect(userEmails()).toEqual([]);
    expect(rows("SELECT used_at FROM invite")).toEqual([{ used_at: null }]);
  });

  describe("who gets a code", () => {
    it.each(["email-verification", "forget-password", "change-email"])(
      "refuses type %s before anything is sent or stored",
      async (type) => {
        const { auth, lines, readCode } = await withConsoleMail({ signup: "open" });
        await seedAdminByCode(auth, readCode);
        const before = codesMailed(lines);
        const response = await send(auth, "admin@example.test", type);
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ code: "OTP_TYPE_NOT_ADMITTED" });
        expect(codesMailed(lines)).toBe(before);
        expect(rows("SELECT 1 FROM verification WHERE identifier LIKE ?", `${type}%`)).toEqual([]);
      },
    );

    it("mails nobody with no admin and no admin link, and answers as if it had", async () => {
      const { auth, lines } = await withConsoleMail({ signup: "open" });
      const response = await send(auth, "visitor@example.test");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true });
      expect(codesMailed(lines)).toBe(0);
      expect(rows("SELECT 1 FROM verification")).toEqual([]);
    });

    it("does not count an invite that is not the admin's while no admin exists", async () => {
      const { auth, lines } = await withConsoleMail();
      const { cookie } = await plantInvite({ role: "author" });
      expect((await send(auth, "visitor@example.test", "sign-in", cookie)).status).toBe(200);
      expect(codesMailed(lines)).toBe(0);
    });

    it("in invite mode, mails an existing account and nobody else, with one answer", async () => {
      const { auth, lines, readCode } = await withConsoleMail();
      await seedAdminByCode(auth, readCode);
      const before = codesMailed(lines);

      const stranger = await send(auth, "stranger@example.test");
      expect(codesMailed(lines)).toBe(before);
      expect(rows("SELECT 1 FROM verification")).toEqual([]);

      const existing = await send(auth, "ADMIN@example.test");
      expect(codesMailed(lines)).toBe(before + 1);

      expect(stranger.status).toBe(existing.status);
      expect(await stranger.text()).toBe(await existing.text());
    });

    it("in invite mode, mails a new address only with an invite that fits it", async () => {
      const { auth, lines, readCode } = await withConsoleMail();
      await seedAdminByCode(auth, readCode);
      const { cookie } = await plantInvite({ role: null, email: "right@example.test" });
      const before = codesMailed(lines);

      expect((await send(auth, "wrong@example.test", "sign-in", cookie)).status).toBe(200);
      expect(codesMailed(lines)).toBe(before);

      const signedIn = await codeSignIn(auth, "right@example.test", readCode, { cookie });
      expect(signedIn.status).toBe(200);
      expect(roleOf("right@example.test")).toBe(null);
      expect(rows("SELECT role FROM platform_role")).toEqual([{ role: "admin" }]);
      expect(rows("SELECT user_id FROM admitted_user")).toHaveLength(2);
    });

    it("in open mode, mails anyone", async () => {
      const { auth, lines, readCode } = await withConsoleMail({ signup: "open" });
      await seedAdminByCode(auth, readCode);
      const before = codesMailed(lines);
      const signedIn = await codeSignIn(auth, "anyone@example.test", readCode);
      expect(signedIn.status).toBe(200);
      expect(codesMailed(lines)).toBe(before + 1);
      expect(unverifiedIdentities(stateDirectory())).toEqual(NO_UNVERIFIED);
    });

    it("sends the code when a browser's cookie and Sec-Fetch headers are on the request", async () => {
      const { auth, lines } = await withConsoleMail();
      const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
      const response = await call(auth, "/email-otp/send-verification-otp", {
        origin: "http://192.168.1.50:4173",
        cookie: invite,
        headers: {
          "sec-fetch-site": "same-origin",
          "sec-fetch-mode": "cors",
          "sec-fetch-dest": "empty",
        },
        body: { email: "browser@example.test", type: "sign-in" },
      });
      expect(response.status).toBe(200);
      expect(lines).toEqual([expect.stringMatching(/^auth mail: sign-in code/u)]);
    });

    it("does not answer success for a code the library failed to store", async () => {
      const { auth, store } = await openObserved({ mail: "console", signup: "open" });
      const now = new Date().toISOString();
      store.database
        .prepare(
          `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('o', 'o', 'o@example.test', 1, ?, ?)`,
        )
        .run(now, now);
      store.database.exec("INSERT INTO platform_role VALUES ('o', 'admin')");
      const prepare = store.database.prepare.bind(store.database);
      const spy = vi.spyOn(store.database, "prepare").mockImplementation((sql: string) => {
        if (/^insert into "verification"/iu.test(sql)) throw new Error("no verification row");
        return prepare(sql);
      });
      try {
        const response = await send(auth, "stuck@example.test");
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({
          code: "KST_ACCOUNT_STORE_UNAVAILABLE",
          fault: "system",
        });
      } finally {
        spy.mockRestore();
      }
    });
  });

  it("does not let a code past admission when the admin link comes only at sign-in", async () => {
    const { auth, lines, readCode } = await withConsoleMail();
    const email = "code@example.test";
    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
    expect((await send(auth, email, "sign-in", invite)).status).toBe(200);
    const otp = readCode();

    await expectRefused(
      await call(auth, "/sign-in/email-otp", { body: { email, otp } }),
      "KST_SIGN_UP_REFUSED",
      403,
    );
    expect(userEmails()).toEqual([]);
    expect(rows("SELECT 1 FROM session")).toEqual([]);

    expect((await send(auth, email, "sign-in", invite)).status).toBe(200);
    const admitted = await call(auth, "/sign-in/email-otp", {
      cookie: invite,
      body: { email, otp: lastConsoleCode(lines) },
    });
    expect(admitted.status).toBe(200);
    expect(roleOf(email)).toBe("admin");
  });
});

/** An instance over a store this case wraps, after an earlier instance made the store's files. */
async function openWrapped(
  overrides: Partial<ProjectAuthOptions>,
  wrap: (store: AccountStore) => Partial<AccountStore>,
) {
  const options = { ...baseOptions(), ...overrides };
  (await openProjectAuth(options)).close();
  const store = openAccountStore(options.stateDirectory);
  const auth = await createProjectAuth({ ...store, ...wrap(store) }, options);
  opened.push(auth);
  return auth;
}

const reopen = async (auth: ProjectAuth, overrides: Partial<ProjectAuthOptions> = {}) => {
  auth.close();
  opened.splice(opened.indexOf(auth), 1);
  return open(overrides);
};

describe("an open admission's row", () => {
  it("survives another sign-up failing beside it", async () => {
    let auth = await open({ signup: "open" });
    await seedAdmin(auth);
    expect((await signUp(auth, "exists@example.test")).status).toBe(200);
    const [plain, duplicate] = await Promise.all([
      signUp(auth, "plain@example.test"),
      signUp(auth, "exists@example.test"),
    ]);
    expect([plain.status, duplicate.status]).toEqual([200, 422]);
    expect(
      rows(
        `SELECT 1 AS admitted FROM admitted_user WHERE user_id = (SELECT id FROM "user" WHERE email = ?)`,
        "plain@example.test",
      ),
    ).toEqual([{ admitted: 1 }]);
    auth = await reopen(auth);
    expect((await signIn(auth, "plain@example.test")).status).toBe(200);
  });

  it("is written by the next sign-in after a fault answered KST_ACCOUNT_STORE_UNAVAILABLE", async () => {
    let faulted = false;
    let auth = await openWrapped({ signup: "open" }, (store) => ({
      admitUser(userId) {
        if (store.adminExists() && !faulted) {
          faulted = true;
          throw new Error("store fault at the admission row");
        }
        store.admitUser(userId);
      },
    }));
    await seedAdmin(auth);
    const failed = await signUp(auth, "plain@example.test");
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ code: "KST_ACCOUNT_STORE_UNAVAILABLE" });
    expect((await signIn(auth, "plain@example.test")).status).toBe(200);
    expect(
      rows(
        `SELECT 1 AS admitted FROM admitted_user WHERE user_id = (SELECT id FROM "user" WHERE email = ?)`,
        "plain@example.test",
      ),
    ).toEqual([{ admitted: 1 }]);
    auth = await reopen(auth);
    expect((await signIn(auth, "plain@example.test")).status).toBe(200);
  });

  it("is not written for a failed admin claim, which the session hook keeps gating", async () => {
    const faulted = await openFaultedClaim({ signup: "open" });
    expect((await signUp(faulted.auth, "first@example.test", faulted.invite)).status).toBe(503);
    expect(rows("SELECT role FROM platform_role")).toEqual([]);
    expect(rows("SELECT user_id FROM admitted_user")).toEqual([]);
    await expectRefused(
      await signIn(faulted.auth, "first@example.test"),
      "KST_SIGN_UP_REFUSED",
      403,
    );
  });
});

describe("requests that lose after creating a user", () => {
  it("deletes this request's new user when the session hook refuses", async () => {
    const lines: string[] = [];
    let interleave: (() => void) | undefined;
    const auth = await openWrapped(
      { mail: "console", writeTerminal: (line) => lines.push(line) },
      (store) => ({
        isAdmitted(userId) {
          const run = interleave;
          interleave = undefined;
          run?.();
          return store.isAdmitted(userId);
        },
      }),
    );
    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
    const email = "late@example.test";
    const sent = await call(auth, "/email-otp/send-verification-otp", {
      cookie: invite,
      body: { email, type: "sign-in" },
    });
    expect(sent.status).toBe(200);
    // Another request's claim lands between this request's user hook and its session hook. The
    // code path holds no transaction there, so without the delete its user stays.
    interleave = () => {
      const database = new DatabaseSync(`${stateDirectory()}/accounts.sqlite`);
      database.prepare("UPDATE invite SET used_at = 1").run();
      database.close();
    };
    const refused = await call(auth, "/sign-in/email-otp", {
      cookie: invite,
      body: { email, otp: lastConsoleCode(lines), name: email },
    });
    await expectRefused(refused, "KST_INVITE_LINK_INVALID", 400);
    expect(userEmails()).toEqual([]);
  });

  it("keeps a user another request's claim made admin, revoking only this session", async () => {
    let interleave: ((userId: string) => void) | undefined;
    const auth = await openWrapped({}, (store) => ({
      claimInvite(claim) {
        const run = interleave;
        interleave = undefined;
        run?.(claim.userId);
        return store.claimInvite(claim);
      },
    }));
    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
    interleave = (userId) => {
      const database = new DatabaseSync(`${stateDirectory()}/accounts.sqlite`);
      database.prepare("UPDATE invite SET used_at = 1").run();
      database.prepare("INSERT INTO admitted_user VALUES (?)").run(userId);
      database.prepare("INSERT INTO platform_role VALUES (?, 'admin')").run(userId);
      database.close();
    };
    await expectRefused(
      await signUp(auth, "o@example.test", invite),
      "KST_INVITE_LINK_INVALID",
      400,
    );
    expect(userEmails()).toEqual(["o@example.test"]);
    expect(roleOf("o@example.test")).toBe("admin");
    expect(rows("SELECT token FROM session")).toEqual([]);
  });
});

describe("tightening auth.signup", () => {
  it("keeps an account an open sign-up admitted, and stops new accounts", async () => {
    const open1 = await open({ signup: "open" });
    await seedAdmin(open1);
    expect((await signUp(open1, "plain@example.test")).status).toBe(200);
    expect(roleOf("plain@example.test")).toBe(null);
    open1.close();
    opened.pop();

    const auth = await open();
    expect((await signIn(auth, "plain@example.test")).status).toBe(200);
    await expectRefused(await signUp(auth, "new@example.test"), "KST_SIGN_UP_REFUSED", 403);
  });
});

describe("a user with no admission gets no session", () => {
  /** A signed-up user with no admission, on an invite-only project. */
  async function userWithNoRow() {
    const auth = await open({ signup: "open" });
    await seedAdmin(auth);
    expect((await signUp(auth, "plain@example.test")).status).toBe(200);
    auth.close();
    opened.pop();
    const database = new DatabaseSync(`${stateDirectory()}/accounts.sqlite`);
    database
      .prepare(`DELETE FROM admitted_user WHERE user_id = (SELECT id FROM "user" WHERE email = ?)`)
      .run("plain@example.test");
    database.close();
    return open();
  }

  it("refuses a sign-in with KST_SIGN_UP_REFUSED and leaves no session", async () => {
    const auth = await userWithNoRow();
    const sessions = rows("SELECT token FROM session");
    await expectRefused(await signIn(auth, "plain@example.test"), "KST_SIGN_UP_REFUSED", 403);
    expect(rows("SELECT token FROM session")).toEqual(sessions);
  });

  it("refuses with KST_INVITE_LINK_INVALID when the invite held is dead, and clears it", async () => {
    const auth = await userWithNoRow();
    const { cookie } = await plantInvite({ role: null, expiresAt: 1 });
    const response = await signIn(auth, "plain@example.test", cookie);
    expect(response.headers.getSetCookie().join()).toContain(".invite=; Max-Age=0");
    await expectRefused(response, "KST_INVITE_LINK_INVALID", 400);
  });

  it("admits a valid invite, whose claim admits, so later sign-ins need none", async () => {
    const auth = await userWithNoRow();
    const { cookie, hash } = await plantInvite({ role: null });
    expect((await signIn(auth, "plain@example.test", cookie)).status).toBe(200);
    expect(usedAt(hash)).toEqual(expect.any(Number));
    expect(
      rows(
        `SELECT 1 AS admitted FROM admitted_user WHERE user_id = (SELECT id FROM "user" WHERE email = ?)`,
        "plain@example.test",
      ),
    ).toEqual([{ admitted: 1 }]);
    expect((await signIn(auth, "plain@example.test")).status).toBe(200);
  });

  it("lets a user a failed claim left behind finish with the link, and refuses without it", async () => {
    const faulted = await openFaultedClaim();
    const failed = await signUp(faulted.auth, "first@example.test", faulted.invite);
    expect(failed.status).toBe(503);
    expect(rows("SELECT role FROM platform_role")).toEqual([]);

    // The address is taken, so sign-up can only say so; signing in holding the link finishes it.
    expect((await signUp(faulted.auth, "first@example.test", faulted.invite)).status).toBe(422);
    await expectRefused(
      await signIn(faulted.auth, "first@example.test"),
      "KST_SIGN_UP_REFUSED",
      403,
    );
    const finished = await signIn(faulted.auth, "first@example.test", faulted.invite);
    expect(finished.status).toBe(200);
    expect(roleOf("first@example.test")).toBe("admin");
  });
});

describe("claims happen only on routes that sign someone in", () => {
  it("does not refuse a password change over a dead invite cookie", async () => {
    const auth = await open();
    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
    const admin = sessionCookie(await signUp(auth, "admin@example.test", invite));
    const { cookie: dead } = await plantInvite({ role: null, expiresAt: 1 });

    const newPassword = "another long enough password";
    const changed = await call(auth, "/change-password", {
      cookie: `${admin}; ${dead}`,
      body: { currentPassword: PASSWORD, newPassword, revokeOtherSessions: true },
    });
    expect(changed.status).toBe(200);
    expect(setsSession(changed)).toBe(true);
    const next = sessionCookie(changed);
    expect(await sessionUser(auth, next)).toBe("admin@example.test");
    expect(
      (
        await call(auth, "/sign-in/email", {
          body: { email: "admin@example.test", password: newPassword },
        })
      ).status,
    ).toBe(200);
  });

  it("leaves a live invite unused through a password change", async () => {
    const auth = await open();
    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
    const admin = sessionCookie(await signUp(auth, "admin@example.test", invite));
    const { cookie, hash } = await plantInvite({ role: "author" });
    const changed = await call(auth, "/change-password", {
      cookie: `${admin}; ${cookie}`,
      body: {
        currentPassword: PASSWORD,
        newPassword: "another long enough password",
        revokeOtherSessions: true,
      },
    });
    expect(changed.status).toBe(200);
    expect(usedAt(hash)).toBeNull();
  });
});

describe("sign-up/email refuses before the library runs", () => {
  it("refuses alike whether or not the address has an account, with an admin", async () => {
    const auth = await open();
    await seedAdmin(auth);
    await expectRefused(await signUp(auth, "admin@example.test"), "KST_SIGN_UP_REFUSED", 403);
    await expectRefused(await signUp(auth, "nobody@example.test"), "KST_SIGN_UP_REFUSED", 403);
  });

  it("refuses alike with no admin, for an address a failed claim left behind", async () => {
    const auth = await open({ signup: "open" });
    await seedAdmin(auth);
    const database = new DatabaseSync(`${stateDirectory()}/accounts.sqlite`);
    database.exec("DELETE FROM platform_role");
    database.close();
    await expectRefused(await signUp(auth, "admin@example.test"), "KST_SIGN_UP_REFUSED", 403);
    await expectRefused(await signUp(auth, "nobody@example.test"), "KST_SIGN_UP_REFUSED", 403);
  });

  it("refuses alike holding a dead invite", async () => {
    const auth = await open();
    await seedAdmin(auth);
    const { cookie } = await plantInvite({ role: null, usedAt: 1 });
    await expectRefused(
      await signUp(auth, "admin@example.test", cookie),
      "KST_INVITE_LINK_INVALID",
      400,
    );
    await expectRefused(
      await signUp(auth, "nobody@example.test", cookie),
      "KST_INVITE_LINK_INVALID",
      400,
    );
  });

  it("keeps open mode's 422 for an address in use", async () => {
    const auth = await open({ signup: "open" });
    await seedAdmin(auth);
    expect((await signUp(auth, "admin@example.test")).status).toBe(422);
  });

  it("leaves a body of the wrong type to the library's own 400", async () => {
    const auth = await open();
    await seedAdmin(auth);
    const response = await call(auth, "/sign-up/email", {
      body: { email: 7, password: PASSWORD, name: "x" },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("OIDC callbacks", () => {
  let idp: OidcStub;
  const providers = () => [
    {
      id: "idp",
      discoveryUrl: idp.discoveryUrl,
      clientId: idp.clientId,
      clientSecret: idp.clientSecret,
    },
  ];

  beforeAll(async () => {
    idp = await startOidcStub();
  });
  afterAll(() => idp.close());

  /** To the moment the provider has redirected back; the callback is the caller's to run. */
  async function toCallback(auth: ProjectAuth, email: string, jar: CookieJar, name?: string) {
    const started = await call(auth, "/sign-in/social", {
      cookie: jar.header,
      body: { provider: "idp", callbackURL: "/" },
    });
    jar.take(started);
    const { url } = (await started.json()) as { url: string };
    idp.profile = {
      sub: email,
      email,
      emailVerified: true,
      ...(name === undefined ? {} : { name }),
    };
    const authorized = await fetch(url, { redirect: "manual" });
    return new Request(authorized.headers.get("location")!, {
      headers: { host: "127.0.0.1:4173", cookie: jar.header },
    });
  }

  it("redirects a refusal to the sign-in page with the code: no session, no user", async () => {
    const auth = await open({ oidc: providers() });
    const callback = await auth.handle(
      await toCallback(auth, "visitor@example.test", new CookieJar()),
      freshClient(),
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/__karst/sign-in?error=KST_SIGN_UP_REFUSED");
    expect(setsSession(callback)).toBe(false);
    expect(userEmails()).toEqual([]);
    expect(rows("SELECT 1 FROM session")).toEqual([]);
    expect(rows("SELECT 1 FROM account")).toEqual([]);
  });

  it("ignores a client-chosen error URL for an admission refusal", async () => {
    const auth = await open({ oidc: providers() });
    const jar = new CookieJar();
    const started = await call(auth, "/sign-in/social", {
      body: { provider: "idp", callbackURL: "/", errorCallbackURL: "/elsewhere" },
    });
    jar.take(started);
    const { url } = (await started.json()) as { url: string };
    idp.profile = { sub: "visitor", email: "visitor@example.test", emailVerified: true };
    const authorized = await fetch(url, { redirect: "manual" });
    const callback = await auth.handle(
      new Request(authorized.headers.get("location")!, {
        headers: { host: "127.0.0.1:4173", cookie: jar.header },
      }),
      freshClient(),
    );
    expect(callback.headers.get("location")).toBe("/__karst/sign-in?error=KST_SIGN_UP_REFUSED");
  });

  it("admits the admin link through the callback", async () => {
    const auth = await open({ oidc: providers() });
    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
    const callback = await auth.handle(
      await toCallback(auth, "admin@example.test", new CookieJar(invite)),
      freshClient(),
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/");
    expect(setsSession(callback)).toBe(true);
    expect(callback.headers.getSetCookie().join()).toContain(".invite=; Max-Age=0");
    expect(roleOf("admin@example.test")).toBe("admin");
  });

  it("refuses sign-in/social's ID token branch before the library, valid token or not", async () => {
    const auth = await open({ signup: "open", oidc: providers() });
    await seedAdmin(auth);
    const profile = { sub: "direct", email: "direct@example.test", emailVerified: true };
    const nonce = "a-nonce";
    const response = await call(auth, "/sign-in/social", {
      body: {
        provider: "idp",
        callbackURL: "/",
        idToken: { token: idp.signIdToken(profile, nonce), nonce },
      },
    });
    expect(response.status).toBe(400);
    expect(setsSession(response)).toBe(false);
    expect(await response.json()).toMatchObject({ code: "ID_TOKEN_NOT_ADMITTED" });
    expect(userEmails()).toEqual(["admin@example.test"]);
  });

  it("refuses a provider's name or email over the bound with KST_ACCOUNT_DETAILS_TOO_LONG, which the page words", async () => {
    const auth = await open({ signup: "open", oidc: providers() });
    await seedAdmin(auth);
    const cases = [
      { email: "long-name@example.test", name: "n".repeat(ACCOUNT_NAME_MAX_LENGTH + 1) },
      { email: emailOfLength(ACCOUNT_EMAIL_MAX_LENGTH + 1), name: "Long Email" },
    ];
    for (const { email, name } of cases) {
      const callback = await auth.handle(
        await toCallback(auth, email, new CookieJar(), name),
        freshClient(),
      );
      expect(callback.status).toBe(302);
      expect(callback.headers.get("location")).toBe(
        "/__karst/sign-in?error=KST_ACCOUNT_DETAILS_TOO_LONG",
      );
      expect(setsSession(callback)).toBe(false);
    }
    expect(userEmails()).toEqual(["admin@example.test"]);
    expect(rows("SELECT 1 FROM session")).toEqual([]);
    expect(rows("SELECT 1 FROM account")).toHaveLength(1);

    const page = await (
      await openPage(auth, "/__karst/sign-in?error=KST_ACCOUNT_DETAILS_TOO_LONG")
    ).text();
    expect(page).toContain(
      `${ADMISSION_REFUSALS.KST_ACCOUNT_DETAILS_TOO_LONG.message} (KST_ACCOUNT_DETAILS_TOO_LONG)`,
    );

    // At the bound it is kept whole.
    const atBound = "m".repeat(ACCOUNT_NAME_MAX_LENGTH);
    const kept = await auth.handle(
      await toCallback(auth, "at-bound@example.test", new CookieJar(), atBound),
      freshClient(),
    );
    expect(setsSession(kept)).toBe(true);
    expect(rows(`SELECT name FROM "user" WHERE email = 'at-bound@example.test'`)).toEqual([
      { name: atBound },
    ]);
  });

  it("gives one admin when several callbacks race on one link", async () => {
    const { auth, claims } = await openObserved({ oidc: providers() });
    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
    const callbacks: Request[] = [];
    for (let index = 0; index < 4; index += 1) {
      callbacks.push(await toCallback(auth, `racer-${index}@example.test`, new CookieJar(invite)));
    }
    const responses = await Promise.all(
      callbacks.map((request) => auth.handle(request, freshClient())),
    );

    expect(claims.filter(({ won }) => !won).length).toBeGreaterThan(0);
    const winners = responses.filter((response) => setsSession(response));
    expect(winners).toHaveLength(1);
    for (const response of responses) {
      if (setsSession(response)) continue;
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(
        "/__karst/sign-in?error=KST_INVITE_LINK_INVALID",
      );
    }
    expect(rows(`SELECT role FROM platform_role`)).toEqual([{ role: "admin" }]);
    expect(rows(`SELECT 1 FROM "user"`)).toHaveLength(1);
    expect(rows("SELECT 1 FROM session")).toHaveLength(1);
    expect(rows("SELECT 1 FROM account")).toHaveLength(1);
  });
});

describe("name and email bounds at creation", () => {
  const nameOf = (email: string) =>
    rows(`SELECT name FROM "user" WHERE email = ?`, email).at(0)?.name;

  it("refuses a password sign-up over either bound with KST_ACCOUNT_DETAILS_TOO_LONG, leaving no user", async () => {
    const auth = await open({ signup: "open" });
    await seedAdmin(auth);
    const over = [
      { email: "long-name@example.test", name: "n".repeat(ACCOUNT_NAME_MAX_LENGTH + 1) },
      // 129 code points, 257 UTF-16 code units: the bound counts code units.
      { email: "emoji@example.test", name: `${"\u{1F600}".repeat(128)}a` },
      { email: emailOfLength(ACCOUNT_EMAIL_MAX_LENGTH + 1), name: "" },
    ];
    for (const { email, name } of over) {
      const response = await call(auth, "/sign-up/email", {
        body: { email, password: PASSWORD, name },
      });
      await expectRefused(response, "KST_ACCOUNT_DETAILS_TOO_LONG", 400);
    }
    expect(userEmails()).toEqual(["admin@example.test"]);
    expect(rows("SELECT 1 FROM session")).toEqual([]);
    expect(rows("SELECT 1 FROM account")).toHaveLength(1);

    const atBound = {
      email: emailOfLength(ACCOUNT_EMAIL_MAX_LENGTH),
      name: "m".repeat(ACCOUNT_NAME_MAX_LENGTH),
    };
    const kept = await call(auth, "/sign-up/email", { body: { ...atBound, password: PASSWORD } });
    expect(kept.status).toBe(200);
    expect(nameOf(atBound.email)).toBe(atBound.name);
  });

  it("stores a blank name as empty", async () => {
    const auth = await open({ signup: "open" });
    await seedAdmin(auth);
    const response = await call(auth, "/sign-up/email", {
      body: { email: "blank@example.test", password: PASSWORD, name: "" },
    });
    expect(response.status).toBe(200);
    expect(nameOf("blank@example.test")).toBe("");
  });

  describe("with mail on", () => {
    async function withConsoleMail() {
      const lines: string[] = [];
      const auth = await open({
        signup: "open",
        mail: "console",
        writeTerminal: (line) => lines.push(line),
      });
      const readCode = () => lastConsoleCode(lines);
      await seedAdminByCode(auth, readCode);
      return { auth, readCode };
    }

    const codeSignInNamed = async (
      auth: ProjectAuth,
      readCode: () => string,
      email: string,
      name: string,
    ) => {
      const sent = await call(auth, "/email-otp/send-verification-otp", {
        body: { email, type: "sign-in" },
      });
      expect(sent.status).toBe(200);
      return call(auth, "/sign-in/email-otp", { body: { email, otp: readCode(), name } });
    };

    it("refuses a code sign-up over either bound with KST_ACCOUNT_DETAILS_TOO_LONG, leaving no user", async () => {
      const { auth, readCode } = await withConsoleMail();
      const over = [
        { email: "long-name@example.test", name: "n".repeat(ACCOUNT_NAME_MAX_LENGTH + 1) },
        { email: emailOfLength(ACCOUNT_EMAIL_MAX_LENGTH + 1), name: "" },
      ];
      for (const { email, name } of over) {
        await expectRefused(
          await codeSignInNamed(auth, readCode, email, name),
          "KST_ACCOUNT_DETAILS_TOO_LONG",
          400,
        );
      }
      expect(userEmails()).toEqual(["admin@example.test"]);
      expect(rows("SELECT 1 FROM session")).toEqual([]);
    });

    it("stores a blank name as empty, and a later code sign-in does not change it", async () => {
      const { auth, readCode } = await withConsoleMail();
      const email = "coder@example.test";
      const first = await codeSignInNamed(auth, readCode, email, "");
      expect(first.status).toBe(200);
      expect(nameOf(email)).toBe("");
      await call(auth, "/sign-out", { body: {}, cookie: sessionCookie(first) });

      const again = await codeSignInNamed(auth, readCode, email, "A Later Name");
      expect(again.status).toBe(200);
      expect(nameOf(email)).toBe("");
      // Not even one over the bound: the name is not read once the account exists.
      const over = await codeSignInNamed(auth, readCode, email, "n".repeat(300));
      expect(over.status).toBe(200);
      expect(nameOf(email)).toBe("");
    });
  });
});

describe("concurrent redemption of one admin link", () => {
  const RACERS = 8;

  it("gives exactly one admin, and the losers leave no user, session or session cookie", async () => {
    const { auth, claims } = await openObserved();
    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);

    const responses = await Promise.all(
      Array.from({ length: RACERS }, (_, index) =>
        signUp(auth, `racer-${index}@example.test`, invite),
      ),
    );

    // The race is real only if losers got past the hook, since a claim follows a created user. A
    // sign-up holds the connection across its hash, so each waiting one reaches the hook before
    // the winner gets its turn to claim. A very late arrival may refuse at the hook instead.
    const lost = claims.filter(({ won }) => !won);
    expect(claims.filter(({ won }) => won)).toHaveLength(1);
    expect(lost.length).toBeGreaterThan(1);

    const winners = responses.filter((response) => response.status === 200);
    expect(winners).toHaveLength(1);
    const winner = winners[0]!;
    const { user } = (await winner.clone().json()) as { user: { email: string } };
    expect(await sessionUser(auth, sessionCookie(winner))).toBe(user.email);
    const clearing = responses.filter((response) =>
      response.headers.getSetCookie().some((line) => /\.session_token=; Max-Age=0/u.test(line)),
    );
    expect(clearing).toHaveLength(lost.length);
    for (const response of responses) {
      if (response !== winner) await expectRefused(response, "KST_INVITE_LINK_INVALID", 400);
    }

    expect(userEmails()).toEqual([user.email]);
    expect(rows("SELECT 1 FROM session")).toHaveLength(1);
    expect(rows("SELECT 1 FROM account")).toHaveLength(1);
    expect(rows("SELECT role FROM platform_role")).toEqual([{ role: "admin" }]);
    expect(roleOf(user.email)).toBe("admin");
    expect(await auth.issueAdminLink()).toBeNull();
  });

  it("gives one winner among code sign-ups, which hold no library transaction", async () => {
    const lines: string[] = [];
    const { auth, claims } = await openObserved({
      mail: "console",
      writeTerminal: (line) => lines.push(line),
    });
    const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
    const codes = new Map<string, string>();
    for (let index = 0; index < RACERS; index += 1) {
      const email = `coder-${index}@example.test`;
      await call(auth, "/email-otp/send-verification-otp", {
        cookie: invite,
        body: { email, type: "sign-in" },
      });
      codes.set(email, /: (\d{6})$/u.exec(lines.at(-1)!)![1]!);
    }

    const responses = await Promise.all(
      [...codes].map(([email, otp]) =>
        call(auth, "/sign-in/email-otp", { cookie: invite, body: { email, otp, name: email } }),
      ),
    );

    expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
    expect(claims.filter(({ won }) => won)).toHaveLength(1);
    expect(claims.filter(({ won }) => !won).length).toBeGreaterThan(0);
    for (const response of responses) {
      if (response.status !== 200) expect(setsSession(response)).toBe(false);
    }
    expect(rows(`SELECT 1 FROM "user"`)).toHaveLength(1);
    expect(rows("SELECT 1 FROM session")).toHaveLength(1);
    expect(rows("SELECT role FROM platform_role")).toEqual([{ role: "admin" }]);
    // At the hook or at the claim, every other request refused with the same code.
    expect(
      new Set(
        await Promise.all(
          responses
            .filter((response) => response.status !== 200)
            .map(async (response) => ((await response.json()) as { code: string }).code),
        ),
      ),
    ).toEqual(new Set(["KST_INVITE_LINK_INVALID"]));
  });
});
