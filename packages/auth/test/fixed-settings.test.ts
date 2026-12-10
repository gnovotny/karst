import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { projectCookiePrefix } from "../src/account-store.js";

const run = promisify(execFile);
const CHILD = fileURLToPath(new URL("./fixtures/fixed-settings-child.ts", import.meta.url));
const TSX = createRequire(import.meta.url).resolve("tsx");

interface Attempt {
  signUpStatus: number;
  signUpCookie: string;
  signInStatus: number;
  signInCookie: string;
  sessionEmail: string | null;
  signOutStatus: number;
}
interface Report {
  nodeEnvironment: string | null;
  libraryDefaultCookie: string;
  plainPrefix: string;
  securePrefix: string;
  hosts: Attempt[];
  advertised: Attempt;
  environmentAfter: Record<string, string | null>;
}

/**
 * A child process, because `vi.resetModules` would not do it: vitest leaves `better-auth` to Node's
 * module cache, so `isProduction` keeps the value from this worker's first import.
 */
async function report(environment: Readonly<Record<string, string>>): Promise<Report> {
  const inherited: NodeJS.ProcessEnv = { ...process.env };
  delete inherited.NODE_ENV;
  delete inherited.TEST;
  delete inherited.VITEST;
  const { stdout } = await run(process.execPath, ["--import", TSX, CHILD], {
    env: { ...inherited, ...environment },
    timeout: 60_000,
  });
  return JSON.parse(stdout) as Report;
}

const HOSTILE_ENVIRONMENT: Readonly<Record<string, string>> = {
  BETTER_AUTH_URL: "http://evil.example",
  BETTER_AUTH_TRUSTED_ORIGINS: "http://evil.example",
  BETTER_AUTH_SECRETS: "1:a-secret-that-would-replace-the-generated-one-entirely",
  PUBLIC_BETTER_AUTH_URL: "http://evil.example",
  BASE_URL: "http://evil.example",
};

describe.each<{
  name: string;
  environment: Readonly<Record<string, string>>;
  nodeEnvironment: string | null;
  defaultSecure: boolean;
}>([
  { name: "NODE_ENV unset", environment: {}, nodeEnvironment: null, defaultSecure: false },
  {
    name: "NODE_ENV=production",
    environment: { NODE_ENV: "production" },
    nodeEnvironment: "production",
    defaultSecure: true,
  },
  {
    name: "NODE_ENV=production with ambient BETTER_AUTH_* and URL names",
    environment: { NODE_ENV: "production", ...HOSTILE_ENVIRONMENT },
    nodeEnvironment: "production",
    defaultSecure: true,
  },
  {
    name: "NODE_ENV unset with ambient BETTER_AUTH_* and URL names",
    environment: HOSTILE_ENVIRONMENT,
    nodeEnvironment: null,
    defaultSecure: false,
  },
])("fixed settings, $name", ({ environment, nodeEnvironment, defaultSecure }) => {
  let result: Report;

  beforeAll(async () => {
    result = await report(environment);
  });

  it("really imported the library under this NODE_ENV", () => {
    expect(result.nodeEnvironment).toBe(nodeEnvironment);
    expect(result.libraryDefaultCookie.startsWith("__Secure-")).toBe(defaultSecure);
  });

  it("works on each LAN Host in turn, with a plain per-project cookie", () => {
    expect(result.hosts).toHaveLength(4);
    for (const attempt of result.hosts) {
      expect(attempt).toMatchObject({ signUpStatus: 200, signInStatus: 200, signOutStatus: 200 });
      expect(attempt.sessionEmail).not.toBeNull();
      for (const line of [attempt.signUpCookie, attempt.signInCookie]) {
        expect(line.startsWith(`${result.plainPrefix}.session_token=`)).toBe(true);
        expect(line).not.toContain("__Secure-");
        expect(line).not.toMatch(/;\s*secure/iu);
        expect(line).toMatch(/;\s*httponly/iu);
      }
    }
  });

  it("marks cookies Secure with an https advertised origin", () => {
    const { advertised } = result;
    expect(advertised).toMatchObject({ signUpStatus: 200, signInStatus: 200, signOutStatus: 200 });
    expect(advertised.sessionEmail).toBe("secure@example.test");
    for (const line of [advertised.signUpCookie, advertised.signInCookie]) {
      expect(line.startsWith(`__Secure-${result.securePrefix}.session_token=`)).toBe(true);
      expect(line).toMatch(/;\s*secure/iu);
    }
  });

  it("removes the library's names from the environment, and only those", () => {
    expect(result.environmentAfter).toEqual({
      BETTER_AUTH_URL: null,
      BETTER_AUTH_TRUSTED_ORIGINS: null,
      BETTER_AUTH_SECRETS: null,
      PUBLIC_BETTER_AUTH_URL: null,
      BASE_URL: null,
      NODE_ENV: nodeEnvironment,
    });
  });
});

describe("cookie prefix", () => {
  it("is a legal cookie name, stable per secret, distinct across secrets", async () => {
    const prefix = await projectCookiePrefix("a".repeat(43));
    expect(prefix).toMatch(/^karst-[0-9a-f]{12}$/u);
    expect(await projectCookiePrefix("a".repeat(43))).toBe(prefix);
    expect(await projectCookiePrefix("b".repeat(43))).not.toBe(prefix);
  });
});

describe("in-process settings", () => {
  it("recognises every login cookie the library and the invite set, in both forms, and no other", async () => {
    const { openProjectAuth } = await import("../src/index.js");
    const { call, openAdminLink, PASSWORD, sessionCookie, temporaryDirectory } =
      await import("./support.js");
    const root = temporaryDirectory();
    const auth = await openProjectAuth({
      stateDirectory: `${root.path}/auth`,
      signup: "open",
      writeTerminal: () => {},
      advertisedOrigin: "https://app.example.test",
    });
    try {
      const origin = "https://app.example.test";
      const invite = await openAdminLink(auth, (await auth.issueAdminLink())!, origin);
      const secure = sessionCookie(
        await call(auth, "/sign-up/email", {
          origin,
          cookie: invite,
          body: { email: "cookie@example.test", password: PASSWORD, name: "c" },
        }),
      );
      const secureName = secure.split("=", 1)[0]!;
      expect(secureName.startsWith("__Secure-karst-")).toBe(true);
      const prefix = secureName.slice("__Secure-".length, -".session_token".length);
      for (const name of [
        secureName,
        invite.split("=", 1)[0]!,
        `${prefix}.session_token`,
        `${prefix}.session_data.0`,
        `__Secure-${prefix}.dont_remember`,
      ]) {
        expect([name, auth.isLoginCookie(name)]).toEqual([name, true]);
      }
      for (const name of [
        "",
        "theme",
        prefix,
        "karst-000000000000.session_token",
        `x${prefix}.a`,
      ]) {
        expect([name, auth.isLoginCookie(name)]).toEqual([name, false]);
      }
    } finally {
      auth.close();
      root.remove();
    }
  });

  it("runs the library's origin check under NODE_ENV=test too", async () => {
    expect(process.env.NODE_ENV).toBe("test");
    const { openProjectAuth } = await import("../src/index.js");
    const { seedAdmin, signUp, temporaryDirectory } = await import("./support.js");
    const root = temporaryDirectory();
    const auth = await openProjectAuth({
      stateDirectory: `${root.path}/auth`,
      signup: "open",
      writeTerminal: () => {},
    });
    try {
      await seedAdmin(auth);
      const cookie = await signUp(auth, "origin@example.test");
      const response = await auth.handle(
        new Request("http://127.0.0.1:4173/__karst/auth/revoke-sessions", {
          method: "POST",
          headers: {
            host: "127.0.0.1:4173",
            origin: "http://evil.example",
            cookie,
            "content-type": "application/json",
          },
          body: "{}",
        }),
        { remoteAddress: "10.50.0.1" },
      );
      expect(response.status).toBe(403);
    } finally {
      auth.close();
      root.remove();
    }
  });
});
