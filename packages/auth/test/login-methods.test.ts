// Each login method end to end, against a local SMTP stub and a local OIDC stub.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openProjectAuth, type ProjectAuth, type ProjectAuthOptions } from "../src/index.js";
import { openMailDelivery } from "../src/login-methods.js";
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
  storeRows,
  temporaryDirectory,
  unverifiedIdentities,
} from "./support.js";
import { startOidcStub, type IdentityProfile, type OidcStub } from "./stubs/oidc-stub.js";
import { codeInMail, startSmtpStub, type SmtpStub } from "./stubs/smtp-stub.js";

const EMAIL_CODE_ROUTES = [
  ["/email-otp/send-verification-otp", { email: "x@example.test", type: "sign-in" }],
  ["/sign-in/email-otp", { email: "x@example.test", otp: "000000" }],
  ["/email-otp/verify-email", { email: "x@example.test", otp: "000000" }],
] as const;

let root: ReturnType<typeof temporaryDirectory>;
let opened: ProjectAuth[];
const stateDirectory = () => `${root.path}/auth`;

beforeEach(() => {
  root = temporaryDirectory();
  opened = [];
});
afterEach(() => {
  for (const auth of opened) auth.close();
  root.remove();
});

async function open(overrides: Partial<ProjectAuthOptions> = {}): Promise<ProjectAuth> {
  const auth = await openProjectAuth({
    stateDirectory: stateDirectory(),
    signup: "open",
    writeTerminal: () => {},
    ...overrides,
  });
  opened.push(auth);
  return auth;
}

const rows = (sql: string, ...params: string[]) => storeRows(stateDirectory(), sql, ...params);

const signUpPassword = (auth: ProjectAuth, email: string, password = PASSWORD) =>
  call(auth, "/sign-up/email", { body: { email, password, name: email } });
const signInPassword = (auth: ProjectAuth, email: string, password = PASSWORD) =>
  call(auth, "/sign-in/email", { body: { email, password } });

describe("passwords with no mail", () => {
  it("signs up and signs in, and stores an argon2id hash", async () => {
    const auth = await open();
    await seedAdmin(auth);
    const signedUp = await signUpPassword(auth, "plain@example.test");
    expect(signedUp.status).toBe(200);
    expect(await sessionUser(auth, sessionCookie(signedUp))).toBe("plain@example.test");

    const signedIn = await signInPassword(auth, "plain@example.test");
    expect(signedIn.status).toBe(200);
    expect(await sessionUser(auth, sessionCookie(signedIn))).toBe("plain@example.test");

    expect((await signInPassword(auth, "plain@example.test", "wrong password here")).status).toBe(
      401,
    );
    const [credential] = rows(
      `SELECT password FROM account WHERE providerId = 'credential' AND userId =
        (SELECT id FROM "user" WHERE email = 'plain@example.test')`,
    );
    expect(credential?.password).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/u);
    expect(storeBytes(stateDirectory())).not.toContain(PASSWORD);
  });

  it.each(EMAIL_CODE_ROUTES)("answers 404 for %s, with no plugin behind it", async (path, body) => {
    const auth = await open();
    const response = await call(auth, path, { body });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("auth-route-not-found");
  });

  it("registers no emailOTP plugin, so nothing can delete an unverified password", async () => {
    const { projectAuthOptions } = await import("../src/instance-settings.js");
    const { openAccountStore } = await import("../src/account-store.js");
    const store = openAccountStore(stateDirectory());
    try {
      const input = { store, cookiePrefix: "p", signup: "open", writeLine: () => {} } as const;
      const pluginIds = (settings: ReturnType<typeof projectAuthOptions>) =>
        settings.plugins?.map((plugin) => plugin.id);
      expect(pluginIds(projectAuthOptions(input))).toEqual([]);
      expect(pluginIds(projectAuthOptions({ ...input, mail: "console" }))).toEqual([
        "email-otp",
        "karst-set-password",
      ]);
    } finally {
      store.close();
    }
  });
});

describe("console mail", () => {
  it("sends the code to the terminal and nowhere else", async () => {
    const lines: string[] = [];
    const consoles = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method),
    );
    const stdout = vi.spyOn(process.stdout, "write");
    const stderr = vi.spyOn(process.stderr, "write");
    try {
      const auth = await open({ mail: "console", writeTerminal: (line) => lines.push(line) });
      await seedAdminByCode(auth, () => lastConsoleCode(lines));
      const before = lines.length;

      const sent = await call(auth, "/email-otp/send-verification-otp", {
        body: { email: "mine@example.test", type: "sign-in" },
      });
      expect(sent.status).toBe(200);
      const code = lastConsoleCode(lines);
      expect(lines.length).toBe(before + 1);
      expect(lines.at(-1)).toBe(`auth mail: sign-in code for mine@example.test: ${code}`);

      for (const spy of [...consoles, stdout, stderr]) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(code);
      }
      // The library's logger writes to the same terminal function, at error level: not this.
      expect(lines.filter((line) => line.includes(code))).toHaveLength(1);
      expect(storeBytes(stateDirectory())).not.toContain(code);
    } finally {
      for (const spy of [...consoles, stdout, stderr]) spy.mockRestore();
    }
  });
});

describe("accounts with mail on", () => {
  async function withAdmin(overrides: Partial<ProjectAuthOptions> = {}) {
    const lines: string[] = [];
    const auth = await open({
      mail: "console",
      writeTerminal: (line) => lines.push(line),
      ...overrides,
    });
    const readCode = () => lastConsoleCode(lines);
    await seedAdminByCode(auth, readCode);
    return { auth, lines, readCode };
  }

  const expectNoUnverified = () =>
    expect(unverifiedIdentities(stateDirectory())).toEqual(NO_UNVERIFIED);
  const credentials = (email: string) =>
    rows(
      `SELECT 1 FROM account WHERE providerId = 'credential' AND userId =
         (SELECT id FROM "user" WHERE email = ?)`,
      email,
    );

  it("starts verified from a code, with no password, in one request", async () => {
    const { auth, readCode } = await withAdmin();
    const email = "new@example.test";
    const signedIn = await codeSignIn(auth, email, readCode);
    expect(signedIn.status).toBe(200);
    expect(await sessionUser(auth, sessionCookie(signedIn))).toBe(email);
    expect(rows(`SELECT emailVerified, name FROM "user" WHERE email = ?`, email)).toEqual([
      { emailVerified: 1, name: email },
    ]);
    expect(credentials(email)).toEqual([]);
    expectNoUnverified();
  });

  it("adds a password afterwards, and the library's rules hold", async () => {
    const { auth, readCode } = await withAdmin();
    const email = "password@example.test";
    const cookie = sessionCookie(await codeSignIn(auth, email, readCode));
    const accounts = () => call(auth, "/list-accounts", { cookie });
    const set = (newPassword: string, withCookie = cookie) =>
      call(auth, "/set-password", { cookie: withCookie, body: { newPassword } });

    const before = (await (await accounts()).json()) as { providerId: string }[];
    expect(before.map((one) => one.providerId)).not.toContain("credential");

    expect((await set("short")).status).toBe(400);
    expect((await set(PASSWORD)).status).toBe(200);
    const after = (await (await accounts()).json()) as { providerId: string }[];
    expect(after.map((one) => one.providerId)).toContain("credential");
    expect(credentials(email)).toHaveLength(1);
    expect(JSON.stringify(after)).not.toMatch(/token|password/iu);

    // The same route cannot replace a password: `change-password` is the way, and it asks for the old.
    const again = await set("another long enough password");
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ code: "PASSWORD_ALREADY_SET" });

    expect((await signInPassword(auth, email)).status).toBe(200);
    expectNoUnverified();
  });

  it("answers parallel set-password calls with one 200, whose password is the one that works", async () => {
    const { auth, readCode } = await withAdmin();
    const email = "parallel@example.test";
    const cookie = sessionCookie(await codeSignIn(auth, email, readCode));
    const passwords = ["first long enough password", "second long enough password"];
    const answers = await Promise.all(
      passwords.map((newPassword) =>
        call(auth, "/set-password", { cookie, body: { newPassword } }),
      ),
    );
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 400]);
    expect(credentials(email)).toHaveLength(1);
    const winner = passwords[answers.findIndex((answer) => answer.status === 200)]!;
    const signedIn = await call(auth, "/sign-in/email", { body: { email, password: winner } });
    expect(signedIn.status).toBe(200);
  });

  it("asks a session and a same-origin request for set-password", async () => {
    const { auth, readCode } = await withAdmin();
    const email = "guarded@example.test";
    const cookie = sessionCookie(await codeSignIn(auth, email, readCode));

    const anonymous = await call(auth, "/set-password", { body: { newPassword: PASSWORD } });
    expect(anonymous.status).toBe(401);

    const crossSite = await auth.handle(
      new Request("http://127.0.0.1:4173/__karst/auth/set-password", {
        method: "POST",
        headers: {
          host: "127.0.0.1:4173",
          origin: "http://evil.example",
          cookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ newPassword: PASSWORD }),
      }),
      freshClient(),
    );
    expect(crossSite.status).toBe(403);
    expect(credentials(email)).toEqual([]);
  });

  it("keeps a verified account's password through a code sign-in", async () => {
    const { auth, readCode } = await withAdmin();
    const email = "keeps@example.test";
    const cookie = sessionCookie(await codeSignIn(auth, email, readCode));
    expect(
      (await call(auth, "/set-password", { cookie, body: { newPassword: PASSWORD } })).status,
    ).toBe(200);

    expect((await codeSignIn(auth, email, readCode)).status).toBe(200);
    expect(credentials(email)).toHaveLength(1);
    expect((await signInPassword(auth, email)).status).toBe(200);
  });

  it("answers sign-up/email and verify-email 404, so no credential waits on an unproven address", async () => {
    const { auth } = await withAdmin({ signup: "open" });
    const victim = "victim@example.test";
    const signedUp = await signUpPassword(auth, victim, "attacker's chosen password");
    expect(signedUp.status).toBe(404);
    expect(await signedUp.text()).toBe("auth-route-not-found");
    const verified = await call(auth, "/email-otp/verify-email", {
      body: { email: victim, otp: "000000" },
    });
    expect(verified.status).toBe(404);
    expect(rows(`SELECT 1 FROM "user" WHERE email = ?`, victim)).toEqual([]);
    expectNoUnverified();
  });

  it("carries an unverified password account from mail off: password refused, a code replaces it", async () => {
    const email = "before-mail@example.test";
    const off = await open();
    await seedAdmin(off);
    expect((await signUpPassword(off, email)).status).toBe(200);
    off.close();
    opened.pop();

    const lines: string[] = [];
    const auth = await open({ mail: "console", writeTerminal: (line) => lines.push(line) });
    const refused = await signInPassword(auth, email);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe("EMAIL_NOT_VERIFIED");
    expect(setsSession(refused)).toBe(false);
    expect(lines).toEqual([]);

    const signedIn = await codeSignIn(auth, email, () => lastConsoleCode(lines));
    expect(signedIn.status).toBe(200);
    expect(rows(`SELECT emailVerified FROM "user" WHERE email = ?`, email)).toEqual([
      { emailVerified: 1 },
    ]);
    // The password nobody proved goes with the code, so the page offers to set a new one.
    expect(credentials(email)).toEqual([]);
  });
});

describe("SMTP mail", () => {
  let smtp: SmtpStub;
  const smtpMail = (stub = smtp) => ({
    host: stub.host,
    port: stub.port,
    from: "karst@example.test",
    user: "mailer",
    password: "mail-password",
  });

  beforeEach(async () => {
    smtp = await startSmtpStub();
  });
  afterEach(() => smtp.close());

  const lastMailedCode = () => codeInMail(smtp.received.at(-1)!);

  it("sends the code through a real SMTP dialogue with the credentials", async () => {
    const auth = await open({ mail: smtpMail() });
    await seedAdminByCode(auth, lastMailedCode);
    const before = smtp.received.length;

    const signedIn = await codeSignIn(auth, "mine@example.test", lastMailedCode);
    expect(signedIn.status).toBe(200);
    expect(smtp.received).toHaveLength(before + 1);
    const message = smtp.received.at(-1)!;
    expect(message.credentials).toBe("mailer\0mail-password");
    expect(message.from).toContain("karst@example.test");
    expect(message.to.join()).toContain("mine@example.test");
    expect(message.data).toContain("Subject: Your sign-in code");
    expect(codeInMail(message)).toMatch(/^\d{6}$/u);
  });

  it("answers a coded fault when the mail server refuses, and a new code works once it recovers", async () => {
    const lines: string[] = [];
    const auth = await open({ mail: smtpMail(), writeTerminal: (line) => lines.push(line) });
    await seedAdminByCode(auth, lastMailedCode);
    const email = "refused@example.test";
    smtp.refuseMail(true);
    const response = await call(auth, "/email-otp/send-verification-otp", {
      body: { email, type: "sign-in" },
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      code: "KST_LOGIN_MAIL_FAILED",
      fault: "system",
      repair: { id: "report-system-fault" },
      message: expect.stringContaining("no account changed") as string,
    });
    expect(lines.at(-1)).toMatch(/^auth mail: delivery failed \(/u);
    expect(rows(`SELECT 1 FROM "user" WHERE email = ?`, email)).toEqual([]);
    expect(unverifiedIdentities(stateDirectory())).toEqual(NO_UNVERIFIED);

    smtp.refuseMail(false);
    expect((await codeSignIn(auth, email, lastMailedCode)).status).toBe(200);
  });

  it("refuses a server off this machine that offers no TLS, sending no credentials", async () => {
    // 127.0.0.2 reaches the stub on this machine but is not a name the loopback rule knows.
    const remote = await startSmtpStub("127.0.0.2");
    try {
      const lines: string[] = [];
      const auth = await open({
        mail: smtpMail(remote),
        writeTerminal: (line) => lines.push(line),
      });
      const invite = await openAdminLink(auth, (await auth.issueAdminLink())!);
      const response = await call(auth, "/email-otp/send-verification-otp", {
        cookie: invite,
        body: { email: "admin@example.test", type: "sign-in" },
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: "KST_LOGIN_MAIL_FAILED" });
      expect(remote.received).toEqual([]);
      expect(lines.at(-1)).toMatch(/^auth mail: delivery failed \(/u);
    } finally {
      await remote.close();
    }
  });

  it("gives up on a server that accepts the connection and says nothing", async () => {
    smtp.goSilent(true);
    const deliver = await openMailDelivery(smtpMail(), () => {}, 200);
    const started = Date.now();
    await expect(
      deliver({ email: "x@example.test", otp: "000000", type: "sign-in" }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe("OIDC", () => {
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

  async function startSignIn(auth: ProjectAuth, origin: string, jar: CookieJar) {
    const response = await call(auth, "/sign-in/social", {
      origin,
      cookie: jar.header,
      body: { provider: "idp", callbackURL: "/after" },
    });
    jar.take(response);
    return response;
  }

  /** Sign-in, the provider's redirect, and the callback, as a browser walks them. */
  async function walk(
    auth: ProjectAuth,
    profile: IdentityProfile,
    origin = "http://127.0.0.1:4173",
    jar = new CookieJar(),
  ): Promise<{ callback: Response; jar: CookieJar }> {
    const started = await startSignIn(auth, origin, jar);
    expect(started.status).toBe(200);
    const { url } = (await started.json()) as { url: string };
    idp.profile = profile;
    const authorized = await fetch(url, { redirect: "manual" });
    expect(authorized.status).toBe(302);
    const target = authorized.headers.get("location")!;
    expect(target.startsWith(`${origin}/__karst/auth/callback/idp?`)).toBe(true);
    const callback = await auth.handle(
      new Request(target, { headers: { host: new URL(origin).host, cookie: jar.header } }),
      freshClient(),
    );
    jar.take(callback);
    return { callback, jar };
  }

  it("creates a new user, with PKCE and state, and keeps no token in clear", async () => {
    const auth = await open({ oidc: providers() });
    await seedAdmin(auth);
    const exchanged = idp.exchanges;
    const refused = idp.refusedExchanges.length;
    const { callback, jar } = await walk(auth, {
      sub: "new-1",
      email: "New.User@example.test",
      emailVerified: true,
    });
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/after");
    expect(setsSession(callback)).toBe(true);
    expect(await sessionUser(auth, jar.header)).toBe("new.user@example.test");

    const authorize = idp.authorizations.at(-1)!;
    expect(authorize.state).toBeTruthy();
    expect(authorize.codeChallenge).toBeTruthy();
    expect(authorize.codeChallengeMethod).toBe("S256");
    expect(authorize.nonce).toBeTruthy();
    // The stub refuses a wrong secret, verifier or `redirect_uri`, so this exchange got all three right.
    expect(idp.exchanges).toBe(exchanged + 1);
    expect(idp.refusedExchanges.slice(refused)).toEqual([]);
    expect(authorize.redirectUri).toBe("http://127.0.0.1:4173/__karst/auth/callback/idp");

    const [account] = rows(
      `SELECT accountId, accessToken, refreshToken, idToken FROM account WHERE providerId = 'idp'`,
    );
    expect(account?.accountId).toBe("new-1");
    expect(account?.idToken).toBeNull();
    for (const token of idp.issuedTokens) {
      expect(account?.accessToken).not.toBe(token);
      expect(account?.refreshToken).not.toBe(token);
    }
    const bytes = storeBytes(stateDirectory());
    expect(idp.issuedTokens.length).toBeGreaterThan(0);
    for (const token of idp.issuedTokens) expect(bytes).not.toContain(token);
    expect(bytes).not.toContain(idp.clientSecret);
  });

  it("keeps tokens out of clear on a later sign-in, which rewrites them", async () => {
    const auth = await open({ oidc: providers() });
    await seedAdmin(auth);
    const profile = { sub: "again-1", email: "again@example.test", emailVerified: true };
    await walk(auth, profile);
    const { callback } = await walk(auth, profile);
    expect(setsSession(callback)).toBe(true);
    const bytes = storeBytes(stateDirectory());
    for (const token of idp.issuedTokens) expect(bytes).not.toContain(token);
    expect(rows(`SELECT idToken FROM account WHERE providerId = 'idp'`)).toEqual([
      { idToken: null },
    ]);
  });

  it("links an existing verified account on a verified provider email: one user", async () => {
    const lines: string[] = [];
    const auth = await open({
      oidc: providers(),
      mail: "console",
      writeTerminal: (line) => lines.push(line),
    });
    await seedAdminByCode(auth, () => lastConsoleCode(lines));
    const { callback, jar } = await walk(auth, {
      sub: "admin-sub",
      email: "admin@example.test",
      emailVerified: true,
    });
    expect(setsSession(callback)).toBe(true);
    expect(await sessionUser(auth, jar.header)).toBe("admin@example.test");
    expect(rows(`SELECT id FROM "user" WHERE email = 'admin@example.test'`)).toHaveLength(1);
    expect(
      rows(
        `SELECT providerId FROM account WHERE userId =
           (SELECT id FROM "user" WHERE email = 'admin@example.test') ORDER BY providerId`,
      ),
    ).toEqual([{ providerId: "idp" }]);
    expect(unverifiedIdentities(stateDirectory())).toEqual(NO_UNVERIFIED);
  });

  // A string is not verified: the library tests truthiness, so `"false"` would otherwise link.
  it.each([
    ["false", false],
    ['the string "false"', "false"],
    ['the string "true"', "true"],
  ] as const)(
    "refuses a provider email_verified of %s on an existing account, with no session",
    async (_label, emailVerified) => {
      const lines: string[] = [];
      const auth = await open({
        oidc: providers(),
        mail: "console",
        writeTerminal: (line) => lines.push(line),
      });
      await seedAdminByCode(auth, () => lastConsoleCode(lines));
      const { callback } = await walk(auth, {
        sub: "attacker",
        email: "admin@example.test",
        emailVerified,
      });
      expect(callback.status).toBe(302);
      expect(callback.headers.get("location")).toBe("/__karst/sign-in?error=account_not_linked");
      expect(setsSession(callback)).toBe(false);
      expect(rows(`SELECT 1 FROM account WHERE providerId = 'idp'`)).toEqual([]);
      expect(rows(`SELECT 1 FROM session`)).toEqual([]);
    },
  );

  it.each([
    ["false", false],
    ['the string "false"', "false"],
  ] as const)(
    "with mail on, refuses a new identity whose email_verified is %s: no user, no account",
    async (_label, emailVerified) => {
      const lines: string[] = [];
      const auth = await open({
        oidc: providers(),
        mail: "console",
        writeTerminal: (line) => lines.push(line),
      });
      await seedAdminByCode(auth, () => lastConsoleCode(lines));
      const email = "unverified@example.test";
      const { callback } = await walk(auth, { sub: "u-1", email, emailVerified });
      expect(callback.status).toBe(302);
      expect(callback.headers.get("location")).toBe(
        "/__karst/sign-in?error=KST_OIDC_EMAIL_UNVERIFIED",
      );
      expect(setsSession(callback)).toBe(false);
      expect(rows(`SELECT 1 FROM "user" WHERE email = ?`, email)).toEqual([]);
      expect(rows(`SELECT 1 FROM account WHERE providerId = 'idp'`)).toEqual([]);
      expect(unverifiedIdentities(stateDirectory())).toEqual(NO_UNVERIFIED);

      // The same address can still start by proving it with a code.
      expect((await codeSignIn(auth, email, () => lastConsoleCode(lines))).status).toBe(200);
    },
  );

  it("with mail on, creates a verified provider identity verified", async () => {
    const lines: string[] = [];
    const auth = await open({
      oidc: providers(),
      mail: "console",
      writeTerminal: (line) => lines.push(line),
    });
    await seedAdminByCode(auth, () => lastConsoleCode(lines));
    const email = "verified@example.test";
    const { callback } = await walk(auth, { sub: "v-1", email, emailVerified: true });
    expect(setsSession(callback)).toBe(true);
    expect(unverifiedIdentities(stateDirectory())).toEqual(NO_UNVERIFIED);
  });

  it("asks userinfo, with the access token, when the ID token has no email", async () => {
    const auth = await open({ oidc: providers() });
    await seedAdmin(auth);
    const asked = idp.userinfoCalls.length;
    idp.idTokenOmitsEmail = true;
    try {
      const email = "from-userinfo@example.test";
      const { callback, jar } = await walk(auth, { sub: "ui-1", email, emailVerified: true });
      expect(setsSession(callback)).toBe(true);
      expect(await sessionUser(auth, jar.header)).toBe(email);
      expect(idp.userinfoCalls.length).toBe(asked + 1);
      expect(rows(`SELECT emailVerified FROM "user" WHERE email = ?`, email)).toEqual([
        { emailVerified: 1 },
      ]);
    } finally {
      idp.idTokenOmitsEmail = false;
    }
  });

  describe("a callback that was not earned", () => {
    /** To the provider's redirect back, with the callback not yet run. */
    async function toCallback(auth: ProjectAuth, email: string, jar = new CookieJar()) {
      const started = await startSignIn(auth, "http://127.0.0.1:4173", jar);
      const { url } = (await started.json()) as { url: string };
      idp.profile = { sub: email, email, emailVerified: true };
      const authorized = await fetch(url, { redirect: "manual" });
      return { target: new URL(authorized.headers.get("location")!), jar };
    }

    const run = (auth: ProjectAuth, target: URL, jar: CookieJar) =>
      auth.handle(
        new Request(target, { headers: { host: target.host, cookie: jar.header } }),
        freshClient(),
      );

    const expectNoSignIn = (response: Response) => {
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toMatch(/^\/__karst\/sign-in\?error=/u);
      expect(setsSession(response)).toBe(false);
    };

    it("refuses a forged state", async () => {
      const auth = await open({ oidc: providers() });
      await seedAdmin(auth);
      const { target, jar } = await toCallback(auth, "forged@example.test");
      target.searchParams.set("state", "forged-state");
      expectNoSignIn(await run(auth, target, jar));
      expect(rows(`SELECT 1 FROM "user" WHERE email = 'forged@example.test'`)).toEqual([]);
    });

    it("refuses a state from another browser", async () => {
      const auth = await open({ oidc: providers() });
      await seedAdmin(auth);
      const { target } = await toCallback(auth, "other@example.test");
      expectNoSignIn(await run(auth, target, new CookieJar()));
      expect(rows(`SELECT 1 FROM "user" WHERE email = 'other@example.test'`)).toEqual([]);
    });

    it("refuses a replayed callback", async () => {
      const auth = await open({ oidc: providers() });
      await seedAdmin(auth);
      const { target, jar } = await toCallback(auth, "replay@example.test");
      const replay = new CookieJar();
      for (const pair of jar.header.split("; ")) replay.add(pair);
      const first = await run(auth, target, jar);
      expect(setsSession(first)).toBe(true);
      const sessions = rows("SELECT 1 FROM session").length;
      expectNoSignIn(await run(auth, target, replay));
      expect(rows("SELECT 1 FROM session")).toHaveLength(sessions);
    });

    it("refuses an authorization response from another issuer", async () => {
      const auth = await open({ oidc: providers() });
      await seedAdmin(auth);
      const exchanged = idp.exchanges;
      const { target, jar } = await toCallback(auth, "iss@example.test");
      target.searchParams.set("iss", "http://127.0.0.1:9/not-the-issuer");
      expectNoSignIn(await run(auth, target, jar));
      expect(idp.exchanges).toBe(exchanged);
      expect(rows(`SELECT 1 FROM "user" WHERE email = 'iss@example.test'`)).toEqual([]);
    });

    it("refuses an ID token from another issuer", async () => {
      const auth = await open({ oidc: providers() });
      await seedAdmin(auth);
      idp.idTokenIssuer = "http://127.0.0.1:9/not-the-issuer";
      try {
        const { target, jar } = await toCallback(auth, "idtoken-iss@example.test");
        expectNoSignIn(await run(auth, target, jar));
        expect(rows(`SELECT 1 FROM "user" WHERE email = 'idtoken-iss@example.test'`)).toEqual([]);
      } finally {
        idp.idTokenIssuer = undefined;
      }
    });
  });

  it("with no mail, a new unverified provider account signs in as a password account does", async () => {
    const auth = await open({ oidc: providers() });
    await seedAdmin(auth);
    const email = "unverified@example.test";
    const { callback, jar } = await walk(auth, { sub: "u-2", email, emailVerified: false });
    expect(setsSession(callback)).toBe(true);
    expect(await sessionUser(auth, jar.header)).toBe(email);
    expect(rows(`SELECT emailVerified FROM "user" WHERE email = ?`, email)).toEqual([
      { emailVerified: 0 },
    ]);
  });

  it("refuses to link a verified provider email onto a local account nobody verified", async () => {
    const auth = await open({ oidc: providers() });
    await seedAdmin(auth);
    expect((await signUpPassword(auth, "unproven@example.test")).status).toBe(200);
    const { callback } = await walk(auth, {
      sub: "real-admin",
      email: "unproven@example.test",
      emailVerified: true,
    });
    expect(callback.headers.get("location")).toBe("/__karst/sign-in?error=account_not_linked");
    expect(setsSession(callback)).toBe(false);
  });

  it("follows the request's Host for redirect_uri, across two Hosts in turn", async () => {
    const auth = await open({ oidc: providers() });
    await seedAdmin(auth);
    const hosts = [
      "http://127.0.0.1:4173",
      "http://localhost:5199",
      "http://127.0.0.1:4173",
    ] as const;
    for (const [index, origin] of hosts.entries()) {
      const { callback } = await walk(
        auth,
        { sub: `host-${index}`, email: `host-${index}@example.test`, emailVerified: true },
        origin,
      );
      expect(setsSession(callback)).toBe(true);
      expect(idp.authorizations.at(-1)!.redirectUri).toBe(`${origin}/__karst/auth/callback/idp`);
    }
  });

  describe("KST_OIDC_ORIGIN_INSECURE", () => {
    const LAN = "http://192.168.1.50:4173";

    async function expectRefused(response: Response) {
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({
        code: "KST_OIDC_ORIGIN_INSECURE",
        fault: "user",
      });
    }

    it("refuses sign-in/social on a LAN Host over HTTP, while passwords work there", async () => {
      const auth = await open({ oidc: providers() });
      await seedAdmin(auth, "admin@example.test", LAN);
      const before = idp.authorizations.length;
      await expectRefused(await startSignIn(auth, LAN, new CookieJar()));
      expect(idp.authorizations.length).toBe(before);

      const signedUp = await call(auth, "/sign-up/email", {
        origin: LAN,
        body: { email: "lan@example.test", password: PASSWORD, name: "lan" },
      });
      expect(signedUp.status).toBe(200);
      const signedIn = await call(auth, "/sign-in/email", {
        origin: LAN,
        body: { email: "lan@example.test", password: PASSWORD },
      });
      expect(signedIn.status).toBe(200);
    });

    it("refuses a LAN Host whose advertised origin is plain HTTP", async () => {
      const auth = await open({ oidc: providers(), advertisedOrigin: LAN });
      await expectRefused(await startSignIn(auth, LAN, new CookieJar()));
    });

    it("refuses another Host beside an https advertised origin", async () => {
      const auth = await open({
        oidc: providers(),
        advertisedOrigin: "https://app.example",
      });
      await expectRefused(await startSignIn(auth, LAN, new CookieJar()));
    });

    it.each(["http://localhost:4173", "http://127.0.0.1:4173"])(
      "does not refuse on loopback %s",
      async (origin) => {
        const auth = await open({ oidc: providers() });
        const response = await startSignIn(auth, origin, new CookieJar());
        expect(response.status).toBe(200);
        expect(((await response.json()) as { url: string }).url).toContain(idp.issuer);
      },
    );

    it("does not refuse on an https advertised origin", async () => {
      const auth = await open({
        oidc: providers(),
        advertisedOrigin: "https://app.example",
      });
      const response = await startSignIn(auth, "https://app.example", new CookieJar());
      expect(response.status).toBe(200);
      const { url } = (await response.json()) as { url: string };
      expect(new URL(url).searchParams.get("redirect_uri")).toBe(
        "https://app.example/__karst/auth/callback/idp",
      );
    });
  });
});
