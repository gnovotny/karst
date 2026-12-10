import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAccountStore, type AccountStore } from "../src/account-store.js";
import { openProjectAuth, type ProjectAuth, type ProjectAuthOptions } from "../src/index.js";
import { inviteCookie, inviteTokenHash, newInviteToken } from "../src/invite.js";
import { createProjectAuth } from "../src/project-auth.js";
import {
  call,
  codeSignIn,
  CookieJar,
  freshClient,
  lastConsoleCode,
  PASSWORD,
  seedAdmin,
  seedAdminByCode,
  sessionCookie,
  sessionUser,
  setsSession,
  signUp,
  storeCookiePrefix,
  temporaryDirectory,
} from "./support.js";
import { startOidcStub, type OidcStub } from "./stubs/oidc-stub.js";

const EMAIL = "fault@example.test";

async function expectCoded(response: Response): Promise<void> {
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.getSetCookie()).toEqual([]);
  const body = (await response.json()) as Record<string, unknown>;
  expect(body).toMatchObject({
    code: "KST_ACCOUNT_STORE_UNAVAILABLE",
    fault: "system",
    repair: { id: "report-system-fault", params: { reason: "store-fault" } },
  });
  expect(JSON.stringify(body)).not.toMatch(/sqlite|database is|BetterAuth|stack/iu);
}

describe("account store faults", () => {
  let root: ReturnType<typeof temporaryDirectory>;
  let options: ProjectAuthOptions;
  let store: AccountStore;
  let auth: ProjectAuth;
  let cookie: string;

  beforeEach(async () => {
    root = temporaryDirectory();
    options = {
      stateDirectory: `${root.path}/auth`,
      signup: "open",
      writeTerminal: () => {},
    };
    store = openAccountStore(options.stateDirectory);
    auth = await createProjectAuth(store, options);
    await seedAdmin(auth);
    cookie = await signUp(auth, EMAIL);
  });

  afterEach(() => {
    auth.close();
    root.remove();
  });

  const signIn = (password = PASSWORD) =>
    call(auth, "/sign-in/email", { body: { email: EMAIL, password } });

  describe("closed store", () => {
    beforeEach(() => store.close());

    it("does not clear the cookie or answer 200 on sign-out, and the session survives recovery", async () => {
      await expectCoded(await call(auth, "/sign-out", { body: {}, cookie }));
      const recovered = await openProjectAuth(options);
      try {
        expect(await sessionUser(recovered, cookie)).toBe(EMAIL);
      } finally {
        recovered.close();
      }
    });

    it("codes sign-in and sign-up", async () => {
      await expectCoded(await signIn());
      await expectCoded(
        await call(auth, "/sign-up/email", {
          body: { email: "new@example.test", password: PASSWORD, name: "new" },
        }),
      );
    });

    it("codes a session read rather than answering anonymous", async () => {
      await expectCoded(await call(auth, "/get-session", { cookie }));
    });

    it("codes the sign-in view and the page, rather than answering a view with no admin", async () => {
      await expectCoded(await call(auth, "/sign-in-view"));
      await expectCoded(
        await auth.handle(
          new Request("http://127.0.0.1:4173/__karst/sign-in", {
            headers: { host: "127.0.0.1:4173" },
          }),
          freshClient(),
        ),
      );
    });

    it.each(["/revoke-sessions", "/revoke-other-sessions"])(
      "codes %s rather than reading as not signed in",
      async (path) => {
        await expectCoded(await call(auth, path, { body: {}, cookie }));
        // No cookie is anonymous whatever the store's state, and the library reads nothing.
        expect((await call(auth, path, { body: {} })).status).toBe(401);
      },
    );

    it("codes change-password rather than reading as not signed in", async () => {
      await expectCoded(
        await call(auth, "/change-password", {
          body: { currentPassword: PASSWORD, newPassword: "another good password" },
          cookie,
        }),
      );
    });
  });

  it("does not report other sessions revoked when the store fails during the revocation", async () => {
    expect((await signIn()).status).toBe(200);
    const { database } = store;
    const prepare = database.prepare.bind(database);
    let faulted = false;
    const spy = vi.spyOn(database, "prepare").mockImplementation((sql: string) => {
      // The library's delete of the other session reads it by token first, with a limit, and a
      // fault there makes that delete a silent no-op. Other session reads have no limit or key.
      if (/"session"\."token" = \? limit/u.test(sql)) {
        faulted = true;
        database.close();
      }
      return prepare(sql);
    });
    await expectCoded(await call(auth, "/revoke-other-sessions", { body: {}, cookie }));
    spy.mockRestore();
    expect(faulted).toBe(true);
  });

  describe("read-only store", () => {
    const readOnly = (on: boolean) =>
      store.database.exec(`PRAGMA query_only = ${on ? "ON" : "OFF"}`);

    it("does not clear the cookie or answer 200 on sign-out, and the session survives recovery", async () => {
      readOnly(true);
      await expectCoded(await call(auth, "/sign-out", { body: {}, cookie }));
      expect(await sessionUser(auth, cookie)).toBe(EMAIL);
      readOnly(false);
      expect(await sessionUser(auth, cookie)).toBe(EMAIL);
    });

    it("codes a sign-in, which writes a session", async () => {
      readOnly(true);
      await expectCoded(await signIn());
      readOnly(false);
      expect((await signIn()).status).toBe(200);
    });

    it("codes a sign-up, whose insert the library answers 422", async () => {
      readOnly(true);
      await expectCoded(
        await call(auth, "/sign-up/email", {
          body: { email: "new@example.test", password: PASSWORD, name: "new" },
        }),
      );
    });

    it("still reads sessions, and never reports anonymous for a real one", async () => {
      readOnly(true);
      expect(await sessionUser(auth, cookie)).toBe(EMAIL);
      expect(await sessionUser(auth, "not-a-session=x")).toBeNull();
    });

    describe("with the session due for refresh, which the library turns into 401", () => {
      beforeEach(() => {
        store.database
          .prepare(`UPDATE session SET updatedAt = ?, expiresAt = ?`)
          .run(
            new Date(Date.now() - 2 * 86_400_000).toISOString(),
            new Date(Date.now() + 86_400_000).toISOString(),
          );
        readOnly(true);
      });
      afterEach(() => {
        readOnly(false);
      });

      it.each([
        ["/get-session", undefined],
        ["/revoke-sessions", {}],
        ["/revoke-other-sessions", {}],
        ["/change-password", { currentPassword: PASSWORD, newPassword: "another good password" }],
      ])("codes %s and keeps the cookie and session", async (path, body) => {
        await expectCoded(
          await call(auth, path, { ...(body === undefined ? {} : { body }), cookie }),
        );
        readOnly(false);
        expect(await sessionUser(auth, cookie)).toBe(EMAIL);
      });
    });

    it.each(["/revoke-sessions", "/revoke-other-sessions"])("codes %s", async (path) => {
      expect((await signIn()).status).toBe(200); // revoke-other-sessions writes only with another
      readOnly(true);
      await expectCoded(await call(auth, path, { body: {}, cookie }));
      readOnly(false);
      expect(await sessionUser(auth, cookie)).toBe(EMAIL);
    });
  });

  describe("one failed read, on a store that stays open", () => {
    /** Faults the library's next statement matching `sql`; the check's own statements are unquoted. */
    function faultOnce(sql: RegExp) {
      const { database } = store;
      const prepare = database.prepare.bind(database);
      const state = { faulted: false };
      const spy = vi.spyOn(database, "prepare").mockImplementation((text: string) => {
        if (!state.faulted && sql.test(text)) {
          state.faulted = true;
          throw new Error("disk I/O error");
        }
        return prepare(text);
      });
      return {
        finish() {
          spy.mockRestore();
          expect(state.faulted).toBe(true);
        },
      };
    }
    const SESSION_READ = /from "session"/iu;

    it("codes a revocation that left the other session signed in, and a retry finishes it", async () => {
      const second = sessionCookie(await signIn());
      const fault = faultOnce(/"session"\."token" = \? limit/u);
      await expectCoded(await call(auth, "/revoke-other-sessions", { body: {}, cookie }));
      fault.finish();
      expect(await sessionUser(auth, second)).toBe(EMAIL);

      expect((await call(auth, "/revoke-other-sessions", { body: {}, cookie })).status).toBe(200);
      expect(await sessionUser(auth, second)).toBeNull();
      expect(await sessionUser(auth, cookie)).toBe(EMAIL);
    });

    it.each([
      ["/revoke-sessions", {}],
      ["/revoke-other-sessions", {}],
      ["/change-password", { currentPassword: PASSWORD, newPassword: "another good password" }],
    ])("codes %s rather than reading as not signed in", async (path, body) => {
      const fault = faultOnce(SESSION_READ);
      await expectCoded(await call(auth, path, { body, cookie }));
      fault.finish();
      expect(await sessionUser(auth, cookie)).toBe(EMAIL);
    });

    it("codes get-session rather than reading as anonymous", async () => {
      const fault = faultOnce(SESSION_READ);
      await expectCoded(await call(auth, "/get-session", { cookie }));
      fault.finish();
      expect(await sessionUser(auth, cookie)).toBe(EMAIL);
    });

    it("codes the answer when the check's own read fails", async () => {
      const fault = faultOnce(/^SELECT expiresAt FROM session/u);
      await expectCoded(await call(auth, "/revoke-sessions", { body: {}, cookie }));
      fault.finish();
    });
  });

  describe("the gateway's session read", () => {
    const read = (value: string | undefined = cookie) =>
      auth.readSession(new Headers(value === undefined ? {} : { cookie: value }));
    const expectFault = async (answer: Awaited<ReturnType<typeof read>>) => {
      expect(answer?.kind).toBe("fault");
      await expectCoded((answer as { response: Response }).response);
    };
    const userOf = () =>
      store.database.prepare("SELECT userId, id FROM session").get() as {
        userId: string;
        id: string;
      };

    it("reads a stored role, a missing row as null, and app roles", async () => {
      const { userId } = userOf();
      store.database.prepare("DELETE FROM platform_role").run();
      expect(await read()).toMatchObject({ platformRole: null, roles: [] });
      store.database
        .prepare("INSERT INTO platform_role (user_id, role) VALUES (?, 'author')")
        .run(userId);
      expect(await read()).toMatchObject({ platformRole: "author", roles: [] });
    });

    it("codes a failed role read, never reading the least role", async () => {
      store.database.exec("ALTER TABLE platform_role RENAME TO platform_role_gone");
      await expectFault(await read());
      store.database.exec("ALTER TABLE platform_role_gone RENAME TO platform_role");
    });

    it("names the user and the session, and writes nothing", async () => {
      const { userId, id } = userOf();
      const before = store.database.prepare("SELECT * FROM session").all();
      expect(await read()).toEqual({
        kind: "session",
        userId,
        name: EMAIL,
        email: EMAIL,
        sessionId: id,
        expiresAt: expect.any(Number),
        platformRole: expect.toSatisfy((role) => role === null || typeof role === "string"),
        roles: [],
      });
      expect(store.database.prepare("SELECT * FROM session").all()).toEqual(before);
    });

    it("reads an account created with no name as an empty name", async () => {
      const unnamed = await call(auth, "/sign-up/email", {
        body: { email: "unnamed@example.test", password: PASSWORD, name: "" },
      });
      expect(unnamed.status).toBe(200);
      expect(await read(sessionCookie(unnamed))).toMatchObject({
        kind: "session",
        name: "",
        email: "unnamed@example.test",
      });
    });

    it("is anonymous with no cookie, a forged cookie, or after sign-out", async () => {
      expect(await auth.readSession(new Headers())).toBeNull();
      expect(await read(`${cookie.split("=")[0]!}=forged.signature`)).toBeNull();
      expect((await call(auth, "/sign-out", { body: {}, cookie })).status).toBe(200);
      expect(await read()).toBeNull();
    });

    it("is anonymous for an expired session and for one whose user is gone", async () => {
      const second = sessionCookie(await signIn());
      store.database
        .prepare("UPDATE session SET expiresAt = ?")
        .run(new Date(Date.now() - 1000).toISOString());
      expect(await read()).toBeNull();

      store.database
        .prepare("UPDATE session SET expiresAt = ?")
        .run(new Date(Date.now() + 86_400_000).toISOString());
      store.database.exec("PRAGMA foreign_keys = OFF");
      store.database.prepare(`DELETE FROM "user" WHERE email = ?`).run(EMAIL);
      expect(await read(second)).toBeNull();
    });

    it("codes a closed store, and a cookieless request still needs no store", async () => {
      store.close();
      await expectFault(await read());
      expect(await auth.readSession(new Headers())).toBeNull();
    });

    it("codes one failed read on a store that stays open", async () => {
      const { database } = store;
      const prepare = database.prepare.bind(database);
      let faulted = false;
      const spy = vi.spyOn(database, "prepare").mockImplementation((text: string) => {
        if (!faulted && /from "session"/iu.test(text)) {
          faulted = true;
          throw new Error("disk I/O error");
        }
        return prepare(text);
      });
      await expectFault(await read());
      spy.mockRestore();
      expect(faulted).toBe(true);
      expect((await read())?.kind).toBe("session");
    });

    it("reads a session due for refresh on a read-only store, and leaves it due", async () => {
      const updatedAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
      const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
      store.database
        .prepare(`UPDATE session SET updatedAt = ?, expiresAt = ?`)
        .run(updatedAt, expiresAt);
      store.database.exec("PRAGMA query_only = ON");
      expect((await read())?.kind).toBe("session");
      store.database.exec("PRAGMA query_only = OFF");
      expect(store.database.prepare("SELECT expiresAt FROM session").get()?.expiresAt).toBe(
        expiresAt,
      );
    });

    it("codes an expired session whose delete fails, rather than answering without it", async () => {
      store.database
        .prepare("UPDATE session SET expiresAt = ?")
        .run(new Date(Date.now() - 1000).toISOString());
      store.database.exec("PRAGMA query_only = ON");
      await expectFault(await read());
      store.database.exec("PRAGMA query_only = OFF");
      expect(await read()).toBeNull();
    });
  });

  describe("healthy store", () => {
    it("deletes the session on sign-out and clears the cookie through the library", async () => {
      const response = await call(auth, "/sign-out", { body: {}, cookie });
      expect(response.status).toBe(200);
      const cleared = sessionCookie(response);
      expect(cleared.split("=")[1]).toBe("");
      expect(response.headers.getSetCookie().join()).toContain("Max-Age=0");
      expect(await sessionUser(auth, cookie)).toBeNull();
      expect(store.database.prepare("SELECT count(*) AS n FROM session").get()?.n).toBe(0);
    });

    it("answers sign-out with no session or a forged cookie as a clean success", async () => {
      expect((await call(auth, "/sign-out", { body: {} })).status).toBe(200);
      const forged = await call(auth, "/sign-out", {
        body: {},
        cookie: `${cookie.split("=")[0]!}=forged.signature`,
      });
      expect(forged.status).toBe(200);
      expect(await sessionUser(auth, cookie)).toBe(EMAIL);
    });

    it("refuses a cross-origin sign-out before deleting anything", async () => {
      const request = new Request("http://127.0.0.1:4173/__karst/auth/sign-out", {
        method: "POST",
        headers: {
          host: "127.0.0.1:4173",
          origin: "http://evil.example",
          cookie,
          "content-type": "application/json",
        },
        body: "{}",
      });
      expect((await auth.handle(request, { remoteAddress: "10.30.0.1" })).status).toBe(403);
      expect(await sessionUser(auth, cookie)).toBe(EMAIL);
    });

    it("answers 401 on a session route when there really is no session", async () => {
      expect((await call(auth, "/revoke-sessions", { body: {} })).status).toBe(401);
    });

    it("keeps 401 for a forged cookie, a signed-out session and an expired one", async () => {
      const name = cookie.split("=")[0]!;
      const forged = await call(auth, "/revoke-sessions", {
        body: {},
        cookie: `${name}=forged.signature`,
      });
      expect(forged.status).toBe(401);

      const signedOut = sessionCookie(await signIn());
      expect((await call(auth, "/sign-out", { body: {}, cookie: signedOut })).status).toBe(200);
      const gone = await call(auth, "/revoke-other-sessions", { body: {}, cookie: signedOut });
      expect(gone.status).toBe(401);

      store.database
        .prepare("UPDATE session SET expiresAt = ?")
        .run(new Date(Date.now() - 1000).toISOString());
      expect((await call(auth, "/revoke-sessions", { body: {}, cookie })).status).toBe(401);
    });

    it("revokes what each route claims, and only that", async () => {
      const sessions = () => store.database.prepare("SELECT token FROM session").all().length;
      const second = sessionCookie(await signIn());
      expect((await call(auth, "/revoke-other-sessions", { body: {}, cookie })).status).toBe(200);
      expect(await sessionUser(auth, second)).toBeNull();
      expect(sessions()).toBe(1);

      const third = sessionCookie(await signIn());
      const changed = await call(auth, "/change-password", {
        body: {
          currentPassword: PASSWORD,
          newPassword: "another good password",
          revokeOtherSessions: true,
        },
        cookie,
      });
      expect(changed.status).toBe(200);
      const replacement = sessionCookie(changed);
      expect(await sessionUser(auth, cookie)).toBeNull();
      expect(await sessionUser(auth, third)).toBeNull();
      expect(await sessionUser(auth, replacement)).toBe(EMAIL);

      expect((await call(auth, "/revoke-sessions", { body: {}, cookie: replacement })).status).toBe(
        200,
      );
      expect(sessions()).toBe(0);
    });

    it("does not call a sign-in that lands during a revocation a fault", async () => {
      const { database } = store;
      const prepare = database.prepare.bind(database);
      const user = database.prepare("SELECT userId FROM session").get()?.userId as string;
      let raced = false;
      const spy = vi.spyOn(database, "prepare").mockImplementation((text: string) => {
        if (!raced && text.startsWith("SELECT expiresAt FROM session")) {
          raced = true;
          const now = new Date();
          prepare(
            "INSERT INTO session (id, token, userId, expiresAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)",
          ).run(
            "raced",
            "raced-token",
            user,
            new Date(now.valueOf() + 86_400_000).toISOString(),
            now.toISOString(),
            now.toISOString(),
          );
        }
        return prepare(text);
      });
      const response = await call(auth, "/revoke-sessions", { body: {}, cookie });
      spy.mockRestore();
      expect(raced).toBe(true);
      expect(response.status).toBe(200);
    });

    it("keeps a duplicate email a user error", async () => {
      const duplicate = await call(auth, "/sign-up/email", {
        body: { email: EMAIL, password: PASSWORD, name: "again" },
      });
      expect(duplicate.status).toBe(422);
    });

    it("catches a rejected handler and codes it with no detail", async () => {
      const lines: string[] = [];
      const logged = await createProjectAuth(store, {
        ...options,
        writeTerminal: (line) => lines.push(line),
      });
      // A real rejection: a bad base URL makes `auth.handler` throw before routing.
      process.env.BETTER_AUTH_URL = "not-a-url";
      try {
        await expectCoded(await call(logged, "/get-session", { cookie }));
      } finally {
        delete process.env.BETTER_AUTH_URL;
      }
      expect(lines.join()).toContain("not-a-url");
    });
  });

  describe("with mail on", () => {
    it.each([
      ["/set-password", { newPassword: PASSWORD }],
      ["/list-accounts", undefined],
    ] as const)(
      "codes %s on a closed store rather than reading as signed out",
      async (path, body) => {
        const lines: string[] = [];
        const mailOptions = {
          stateDirectory: `${root.path}/mail-auth`,
          signup: "open",
          mail: "console",
          writeTerminal: (line: string) => lines.push(line),
        } as const;
        const mailStore = openAccountStore(mailOptions.stateDirectory);
        const mailAuth = await createProjectAuth(mailStore, mailOptions);
        await seedAdminByCode(mailAuth, () => lastConsoleCode(lines));
        const signedIn = sessionCookie(
          await codeSignIn(mailAuth, EMAIL, () => lastConsoleCode(lines)),
        );
        mailStore.close();
        await expectCoded(
          await call(mailAuth, path, {
            cookie: signedIn,
            ...(body === undefined ? {} : { body }),
          }),
        );
      },
    );
  });

  describe("on an OIDC callback, a browser navigation", () => {
    let idp: OidcStub;
    let oidcStore: AccountStore;
    let oidcAuth: ProjectAuth;

    beforeEach(async () => {
      idp = await startOidcStub();
      const oidcOptions = {
        stateDirectory: `${root.path}/oidc-auth`,
        signup: "open",
        oidc: [
          {
            id: "idp",
            discoveryUrl: idp.discoveryUrl,
            clientId: idp.clientId,
            clientSecret: idp.clientSecret,
          },
        ],
        writeTerminal: () => {},
      } as const;
      oidcStore = openAccountStore(oidcOptions.stateDirectory);
      oidcAuth = await createProjectAuth(oidcStore, oidcOptions);
      await seedAdmin(oidcAuth);
    });
    afterEach(async () => {
      oidcAuth.close();
      await idp.close();
    });

    async function toCallback(): Promise<Request> {
      const jar = new CookieJar();
      const started = await call(oidcAuth, "/sign-in/social", {
        body: { provider: "idp", callbackURL: "/" },
      });
      jar.take(started);
      const { url } = (await started.json()) as { url: string };
      const email = "callback@example.test";
      idp.profile = { sub: email, email, emailVerified: true };
      const authorized = await fetch(url, { redirect: "manual" });
      return new Request(authorized.headers.get("location")!, {
        headers: { host: "127.0.0.1:4173", cookie: jar.header },
      });
    }

    const expectPageRedirect = (response: Response) => {
      expect(response.status).toBe(302);
      const location = response.headers.get("location")!;
      expect(location).toMatch(
        /^\/__karst\/sign-in\?error=(KST_ACCOUNT_STORE_UNAVAILABLE|internal_server_error)$/u,
      );
      expect(setsSession(response)).toBe(false);
      return location;
    };

    it("redirects to the page when the store is closed, whose message says so", async () => {
      const request = await toCallback();
      oidcStore.close();
      const response = await oidcAuth.handle(request, freshClient());
      const location = expectPageRedirect(response);
      const reopened = await openProjectAuth({
        stateDirectory: `${root.path}/oidc-auth`,
        signup: "open",
        writeTerminal: () => {},
      });
      try {
        const page = await reopened.handle(
          new Request(`http://127.0.0.1:4173${location}`, {
            headers: { host: "127.0.0.1:4173" },
          }),
          freshClient(),
        );
        expect(await page.text()).toContain("account store is unavailable");
      } finally {
        reopened.close();
      }
    });

    it("redirects to the page when the handler itself rejects", async () => {
      const request = await toCallback();
      process.env.BETTER_AUTH_URL = "not-a-url";
      try {
        expectPageRedirect(await oidcAuth.handle(request, freshClient()));
      } finally {
        delete process.env.BETTER_AUTH_URL;
      }
    });

    it("redirects to the page when the claim throws", async () => {
      const invited = await createProjectAuth(
        {
          ...oidcStore,
          claimInvite() {
            throw new Error("store fault at the claim");
          },
        },
        {
          stateDirectory: `${root.path}/oidc-auth`,
          signup: "open",
          oidc: [
            {
              id: "idp",
              discoveryUrl: idp.discoveryUrl,
              clientId: idp.clientId,
              clientSecret: idp.clientSecret,
            },
          ],
          writeTerminal: () => {},
        },
      );
      const token = newInviteToken();
      oidcStore.database
        .prepare(
          "INSERT INTO invite (token_hash, id, email, role, expires_at, used_at, created_at) VALUES (?1, ?1, NULL, 'author', ?, NULL, ?)",
        )
        .run(await inviteTokenHash(token), Date.now() + 60_000, Date.now());
      const held = inviteCookie(await storeCookiePrefix(`${root.path}/oidc-auth`), false)
        .set(token)
        .split(";", 1)[0]!;
      const jar = new CookieJar(held);
      const started = await call(invited, "/sign-in/social", {
        cookie: jar.header,
        body: { provider: "idp", callbackURL: "/" },
      });
      jar.take(started);
      const { url } = (await started.json()) as { url: string };
      const email = "claim-fault@example.test";
      idp.profile = { sub: email, email, emailVerified: true };
      const authorized = await fetch(url, { redirect: "manual" });
      const response = await invited.handle(
        new Request(authorized.headers.get("location")!, {
          headers: { host: "127.0.0.1:4173", cookie: jar.header },
        }),
        freshClient(),
      );
      expect(response.headers.get("location")).toBe(
        "/__karst/sign-in?error=KST_ACCOUNT_STORE_UNAVAILABLE",
      );
      expect(response.status).toBe(302);
    });
  });

  it("uses a sign-in response's cookie for a later sign-out", async () => {
    const signedIn = await signIn();
    const second = sessionCookie(signedIn);
    expect((await call(auth, "/sign-out", { body: {}, cookie: second })).status).toBe(200);
    expect(await sessionUser(auth, second)).toBeNull();
    expect(await sessionUser(auth, cookie)).toBe(EMAIL);
  });
});
