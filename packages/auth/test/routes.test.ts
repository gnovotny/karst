import { withClientAddress } from "../src/client-address.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authRouteTable, matchAuthRoute } from "../src/auth-routes.js";
import { openProjectAuth, type ProjectAuth, type SessionsEnded } from "../src/index.js";
import { answerFromLibrary } from "../src/library-response.js";
import {
  authRequest,
  call,
  freshClient,
  PASSWORD,
  seedAdmin,
  sessionCookie,
  signUp,
  temporaryDirectory,
} from "./support.js";

const NOT_FOUND = "auth-route-not-found";

describe("auth routes", () => {
  const root = temporaryDirectory();
  let auth: ProjectAuth;
  /** Mail and a provider on, so every route in the mail-on table exists. */
  let everyRoute: ProjectAuth;

  beforeAll(async () => {
    everyRoute = await openProjectAuth({
      stateDirectory: `${root.path}/every-route`,
      signup: "open",
      mail: "console",
      oidc: [{ id: "idp", discoveryUrl: "http://127.0.0.1:9/", clientId: "c", clientSecret: "s" }],
      writeTerminal: () => {},
    });
    auth = await openProjectAuth({
      stateDirectory: `${root.path}/auth`,
      signup: "open",
      oidc: [{ id: "idp", discoveryUrl: "http://127.0.0.1:9/", clientId: "c", clientSecret: "s" }],
      writeTerminal: () => {},
    });
    await seedAdmin(auth);
  });

  afterAll(() => {
    auth.close();
    everyRoute.close();
    root.remove();
  });

  describe("what a route reports having ended", () => {
    const signIn = async (email: string) =>
      sessionCookie(await call(auth, "/sign-in/email", { body: { email, password: PASSWORD } }));
    const sessionIdOf = async (cookie: string) => {
      const read = await auth.readSession(new Headers({ cookie }));
      if (read?.kind !== "session") throw new Error("expected a live session");
      return read;
    };
    const handled = async (path: string, options: Parameters<typeof authRequest>[1]) => {
      const ended: SessionsEnded[] = [];
      const response = await auth.handle(
        authRequest(path, options),
        freshClient(),
        async (each) => {
          ended.push(each);
        },
      );
      return { status: response.status, ended };
    };

    it("sign-out: the session it deleted, once the row is gone", async () => {
      const email = "ends-sign-out@example.test";
      const cookie = await signUp(auth, email);
      const other = await signIn(email);
      const { userId, sessionId } = await sessionIdOf(cookie);
      expect(await handled("/sign-out", { body: {}, cookie })).toEqual({
        status: 200,
        ended: [{ userId, sessions: { only: sessionId } }],
      });
      expect(await auth.readSession(new Headers({ cookie }))).toBeNull();
      expect((await sessionIdOf(other)).userId).toBe(userId);
      // The row is gone, so a repeat ends nothing.
      expect(await handled("/sign-out", { body: {}, cookie })).toEqual({ status: 200, ended: [] });
    });

    it("revoke-sessions: all of the holder's", async () => {
      const cookie = await signUp(auth, "ends-revoke@example.test");
      const { userId } = await sessionIdOf(cookie);
      expect(await handled("/revoke-sessions", { body: {}, cookie })).toEqual({
        status: 200,
        ended: [{ userId, sessions: "all" }],
      });
    });

    it("revoke-other-sessions: all but the session it came from", async () => {
      const email = "ends-others@example.test";
      const cookie = await signUp(auth, email);
      const other = await signIn(email);
      const { userId, sessionId } = await sessionIdOf(cookie);
      expect(await handled("/revoke-other-sessions", { body: {}, cookie })).toEqual({
        status: 200,
        ended: [{ userId, sessions: { except: sessionId } }],
      });
      expect(await auth.readSession(new Headers({ cookie: other }))).toBeNull();
      expect((await sessionIdOf(cookie)).sessionId).toBe(sessionId);
    });

    it("change-password: all with revocation, because the library replaces this session too; nothing without", async () => {
      const email = "ends-password@example.test";
      const cookie = await signUp(auth, email);
      const other = await signIn(email);
      const { userId } = await sessionIdOf(cookie);
      const newPassword = "another long enough password";
      expect(
        await handled("/change-password", {
          body: { currentPassword: PASSWORD, newPassword },
          cookie,
        }),
      ).toEqual({ status: 200, ended: [] });
      expect((await sessionIdOf(cookie)).userId).toBe(userId);
      expect((await sessionIdOf(other)).userId).toBe(userId);

      expect(
        await handled("/change-password", {
          body: { currentPassword: newPassword, newPassword: PASSWORD, revokeOtherSessions: true },
          cookie,
        }),
      ).toEqual({ status: 200, ended: [{ userId, sessions: "all" }] });
      expect(await auth.readSession(new Headers({ cookie }))).toBeNull();
      expect(await auth.readSession(new Headers({ cookie: other }))).toBeNull();
    });

    it("reports nothing on a failed answer or a route that ends nothing", async () => {
      const email = "ends-nothing@example.test";
      const cookie = await signUp(auth, email);
      expect(
        await handled("/change-password", {
          body: {
            currentPassword: "not the password",
            newPassword: PASSWORD,
            revokeOtherSessions: true,
          },
          cookie,
        }),
      ).toMatchObject({ status: 400, ended: [] });
      expect(await handled("/revoke-sessions", { body: {} })).toEqual({ status: 401, ended: [] });
      expect(await handled("/sign-in/email", { body: { email, password: PASSWORD } })).toEqual({
        status: 200,
        ended: [],
      });
      expect(await handled("/get-session", { cookie })).toEqual({ status: 200, ended: [] });
    });

    it("keeps a successful answer when the report fails, and says so on the terminal", async () => {
      const lines: string[] = [];
      const directory = temporaryDirectory();
      const local = await openProjectAuth({
        stateDirectory: directory.path,
        signup: "open",
        writeTerminal: (line) => lines.push(line),
      });
      try {
        await seedAdmin(local);
        const cookie = await signUp(local, "ends-failed@example.test");
        const response = await local.handle(
          authRequest("/sign-out", { body: {}, cookie }),
          freshClient(),
          async () => {
            throw new Error("1 of 1 host children did not answer");
          },
        );
        expect(response.status).toBe(200);
        expect(response.headers.getSetCookie().join()).toContain("Max-Age=0");
        expect(await local.readSession(new Headers({ cookie }))).toBeNull();
        expect(lines).toEqual([
          "auth: /__karst/auth/sign-out: live views did not close: 1 of 1 host children did not answer",
        ]);
      } finally {
        local.close();
        directory.remove();
      }
    });
  });

  describe("allowlist", () => {
    type Reached = readonly [
      method: string,
      path: string,
      body: unknown,
      status: number,
      result: RegExp,
    ];

    /** With mail on. Each result only that route's own handler or validation produces. */
    const REACHED: readonly Reached[] = [
      ["POST", "/sign-in/email", {}, 400, /\[body\.email\].*"code":"VALIDATION_ERROR"/u],
      ["POST", "/sign-in/social", {}, 400, /\[body\.provider\].*"code":"VALIDATION_ERROR"/u],
      ["POST", "/sign-out", {}, 200, /^\{"success":true\}$/u],
      ["GET", "/get-session", undefined, 200, /^null$/u],
      ["POST", "/change-password", {}, 400, /\[body\.newPassword\].*"code":"VALIDATION_ERROR"/u],
      ["POST", "/revoke-sessions", {}, 401, /"code":"UNAUTHORIZED"/u],
      ["POST", "/revoke-other-sessions", {}, 401, /"code":"UNAUTHORIZED"/u],
      [
        "POST",
        "/email-otp/send-verification-otp",
        {},
        400,
        /\[body\.email\].*"code":"VALIDATION_ERROR"/u,
      ],
      ["POST", "/sign-in/email-otp", {}, 400, /\[body\.email\].*"code":"VALIDATION_ERROR"/u],
      ["POST", "/set-password", {}, 400, /\[body\.newPassword\].*"code":"VALIDATION_ERROR"/u],
      ["GET", "/list-accounts", undefined, 401, /"code":"UNAUTHORIZED"/u],
    ];

    it.each(REACHED)(
      "%s %s reaches the library's handler",
      async (method, path, body, status, result) => {
        const response = await call(everyRoute, path, {
          method,
          ...(body === undefined ? {} : { body }),
        });
        const text = await response.text();
        expect(response.status, text).toBe(status);
        expect(text).toMatch(result);
      },
    );

    it("reaches sign-up/email only with mail off", async () => {
      const response = await call(auth, "/sign-up/email", { body: {} });
      expect(response.status).toBe(400);
      expect(await response.text()).toMatch(/\[body\.email\].*"code":"VALIDATION_ERROR"/u);
    });

    it("reaches the library's OIDC callback by GET alone", async () => {
      const get = await call(everyRoute, "/callback/idp");
      expect(get.status).toBe(302);
      expect(get.headers.get("location")).toMatch(/^\/__karst\/sign-in\?error=/u);
      const post = await call(everyRoute, "/callback/idp", { body: {} });
      expect(post.status).toBe(404);
      expect(await post.text()).toBe(NOT_FOUND);
    });

    it("answers a listed route's real library result", async () => {
      const cookie = await signUp(auth, "listed@example.test");
      const session = await call(auth, "/get-session", { cookie });
      expect(session.status).toBe(200);
      const signOut = await call(auth, "/sign-out", { body: {}, cookie });
      expect(signOut.status).toBe(200);
    });

    it.each([
      ["GET", "/list-sessions"],
      ["POST", "/revoke-session", { token: "x" }],
      ["POST", "/delete-user", {}],
      ["GET", "/ok"],
      ["GET", "/error"],
      ["POST", "/update-user", { name: "x" }],
      ["POST", "/change-email", { newEmail: "x@example.test" }],
      ["POST", "/request-password-reset", { email: "x@example.test" }],
      ["GET", "/no-such-route"],
      ["GET", "/callback/other"],
      ["POST", "/email-otp/send-verification-otp", { email: "x@example.test", type: "sign-in" }],
      ["POST", "/sign-in/email-otp", { email: "x@example.test", otp: "000000" }],
      ["POST", "/email-otp/verify-email", { email: "x@example.test", otp: "000000" }],
      ["POST", "/set-password", { newPassword: PASSWORD }],
      ["GET", "/list-accounts"],
    ] as const)("%s %s answers 404 even with a session", async (method, path, body?: unknown) => {
      const cookie = await signUp(auth, `${method}${path.replaceAll("/", "-")}@example.test`);
      const response = await call(auth, path, {
        method,
        ...(body === undefined ? {} : { body }),
        cookie,
      });
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(NOT_FOUND);
    });

    it.each([
      ["/sign-up/email", { email: "x@example.test", password: PASSWORD, name: "x" }],
      ["/email-otp/verify-email", { email: "x@example.test", otp: "000000" }],
    ] as const)("%s answers 404 with mail on", async (path, body) => {
      const response = await call(everyRoute, path, { body });
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(NOT_FOUND);
    });

    it("closes each listed path to every other method and spelling", async () => {
      for (const [method, path] of [
        ["GET", "/sign-in/email"],
        ["GET", "/sign-up/email"],
        ["GET", "/sign-out"],
        ["PUT", "/sign-out"],
        ["DELETE", "/sign-out"],
        ["POST", "/get-session"],
        ["HEAD", "/get-session"],
        ["GET", "/get-session/"],
        ["GET", "//get-session"],
        ["GET", "/get%2Dsession"],
      ] as const) {
        const response = await call(auth, path, {
          method,
          ...(method === "POST" ? { body: {} } : {}),
        });
        expect(response.status, `${method} ${path}`).toBe(404);
        if (method !== "HEAD") expect(await response.text(), `${method} ${path}`).toBe(NOT_FOUND);
      }
    });

    it("refuses paths outside the base path", async () => {
      const request = new Request("http://127.0.0.1:4173/api/auth/get-session", {
        headers: { host: "127.0.0.1:4173" },
      });
      expect((await auth.handle(request, freshClient())).status).toBe(404);
    });

    it("lists the mail routes only with mail on, and sign-up/email only with it off", () => {
      const off = authRouteTable({});
      const on = authRouteTable({ mail: "console" });
      for (const [method, path] of [
        ["POST", "/email-otp/send-verification-otp"],
        ["POST", "/sign-in/email-otp"],
        ["POST", "/set-password"],
        ["GET", "/list-accounts"],
      ] as const) {
        expect(matchAuthRoute(off, method, `/__karst/auth${path}`)).toBeUndefined();
        expect(matchAuthRoute(on, method, `/__karst/auth${path}`)).toBeDefined();
      }
      expect(matchAuthRoute(off, "POST", "/__karst/auth/sign-up/email")).toBeDefined();
      expect(matchAuthRoute(on, "POST", "/__karst/auth/sign-up/email")).toBeUndefined();
      expect(matchAuthRoute(on, "POST", "/__karst/auth/email-otp/verify-email")).toBeUndefined();
    });
  });

  describe("session token", () => {
    const hasNoToken = (text: string, cookie: string) => {
      const token = decodeURIComponent(cookie.split("=")[1]!).split(".")[0]!;
      expect(text).not.toContain(token);
      const body = JSON.parse(text) as { token?: unknown; session?: { token?: unknown } };
      expect(body).not.toHaveProperty("token");
      expect(body.session ?? {}).not.toHaveProperty("token");
    };

    it("leaves no raw token in sign-up, sign-in or get-session bodies, and keeps the cookie", async () => {
      const email = "token@example.test";
      const signedUp = await call(auth, "/sign-up/email", {
        body: { email, password: PASSWORD, name: "token" },
      });
      expect(signedUp.status).toBe(200);
      const upCookie = sessionCookie(signedUp);
      const upText = await signedUp.text();
      hasNoToken(upText, upCookie);
      expect(JSON.parse(upText)).toMatchObject({ user: { email } });

      const signedIn = await call(auth, "/sign-in/email", { body: { email, password: PASSWORD } });
      expect(signedIn.status).toBe(200);
      const inCookie = sessionCookie(signedIn);
      const inText = await signedIn.text();
      hasNoToken(inText, inCookie);
      expect(JSON.parse(inText)).toMatchObject({ user: { email } });

      const session = await call(auth, "/get-session", { cookie: inCookie });
      const sessionText = await session.text();
      hasNoToken(sessionText, inCookie);
      expect(JSON.parse(sessionText)).toMatchObject({ user: { email }, session: {} });
    });

    it("passes a null session body through unchanged", async () => {
      const anonymous = await call(auth, "/get-session");
      expect(anonymous.status).toBe(200);
      expect(await anonymous.text()).toBe("null");
    });

    it("keeps a non-JSON or unparseable body's bytes and every Set-Cookie", async () => {
      const text = '{"token":"not json';
      const headers = new Headers({ "content-type": "text/plain" });
      headers.append("set-cookie", "a=1");
      headers.append("set-cookie", "b=2");
      const plain = await answerFromLibrary(new Response(text, { status: 302, headers }));
      expect(plain.status).toBe(302);
      expect(await plain.text()).toBe(text);
      expect(plain.headers.getSetCookie()).toEqual(["a=1", "b=2"]);

      const broken = await answerFromLibrary(
        new Response(text, { headers: { "content-type": "application/json" } }),
      );
      expect(await broken.text()).toBe(text);
    });

    it("codes a library 500, an empty body included", async () => {
      for (const body of [null, "{}"]) {
        const response = await answerFromLibrary(new Response(body, { status: 500 }));
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ code: "KST_ACCOUNT_STORE_UNAVAILABLE" });
      }
    });

    it("sets no-store on every answer", async () => {
      expect((await call(auth, "/get-session")).headers.get("cache-control")).toBe("no-store");
      expect((await call(auth, "/nope")).headers.get("cache-control")).toBe("no-store");
    });
  });

  describe("client address and limiter", () => {
    const attempt = (client: { remoteAddress?: string }, headers?: Record<string, string>) =>
      call(auth, "/sign-in/email", {
        body: { email: "nobody@example.test", password: "wrong password here" },
        client,
        ...(headers === undefined ? {} : { headers }),
      });

    it("limits two addresses separately", async () => {
      const first = freshClient();
      const second = freshClient();
      const statuses = [];
      for (let index = 0; index < 4; index += 1) statuses.push((await attempt(first)).status);
      expect(statuses).toEqual([401, 401, 401, 429]);
      expect((await attempt(second)).status).toBe(401);
      expect((await attempt(first)).status).toBe(429);
    });

    it("hands the library only the socket's address, whatever address headers a client sent", () => {
      const seen = withClientAddress(
        new Request("http://127.0.0.1:4173/x", {
          headers: {
            "x-forwarded-for": "203.0.113.1",
            "x-forwarded-host": "evil.example",
            "x-real-ip": "203.0.113.2",
            forwarded: "for=203.0.113.3",
            "cf-connecting-ip": "203.0.113.4",
            "true-client-ip": "203.0.113.5",
            "x-karst-client-address": "203.0.113.6",
            accept: "text/plain",
          },
        }),
        { remoteAddress: "192.0.2.9" },
      );
      expect([...seen.headers.keys()].sort()).toEqual(["accept", "x-karst-client-address"]);
      expect(seen.headers.get("x-karst-client-address")).toBe("192.0.2.9");
    });

    it("does not let a forged address header split one address into two buckets", async () => {
      const client = freshClient();
      for (let index = 0; index < 3; index += 1) {
        const response = await attempt(client, { "x-forwarded-for": `203.0.113.${index}` });
        expect(response.status).toBe(401);
      }
      for (const header of [
        "x-forwarded-for",
        "x-real-ip",
        "forwarded",
        "cf-connecting-ip",
        "true-client-ip",
        "x-karst-client-address",
      ]) {
        expect((await attempt(client, { [header]: "203.0.113.200" })).status, header).toBe(429);
      }
    });

    it("does not let a forged header reach another client's bucket", async () => {
      const victim = freshClient();
      const attacker = freshClient();
      for (let index = 0; index < 4; index += 1) {
        await attempt(attacker, {
          "x-forwarded-for": victim.remoteAddress,
          "x-karst-client-address": victim.remoteAddress,
        });
      }
      expect((await attempt(victim)).status).toBe(401);
    });

    it("gives a missing address its own bucket, apart from real clients and loopback", async () => {
      const statuses = [];
      for (let index = 0; index < 4; index += 1) statuses.push((await attempt({})).status);
      expect(statuses).toEqual([401, 401, 401, 429]);
      expect((await attempt({ remoteAddress: "127.0.0.1" })).status).toBe(401);
      expect((await attempt(freshClient())).status).toBe(401);
      expect((await attempt({ remoteAddress: "not an address" })).status).toBe(429);
    });

    it("keeps the request's method and body for the library", async () => {
      const request = authRequest("/sign-up/email", {
        body: { email: "body@example.test", password: PASSWORD, name: "body" },
      });
      const response = await auth.handle(request, freshClient());
      expect(response.status).toBe(200);
    });
  });
});
