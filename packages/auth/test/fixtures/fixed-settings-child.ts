// Runs in a fresh process, so the library reads this process's `NODE_ENV` at its one import. The
// parent sets the environment, this reports what the library did, and the parent asserts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProjectAuth, type ProjectAuth } from "../../src/index.js";
import { seedAdmin, storeCookiePrefix } from "../support.js";

const PASSWORD = "correct horse battery staple";

let address = 0;
const client = () => ({ remoteAddress: `10.40.0.${(address += 1)}` });

interface Attempt {
  readonly signUpStatus: number;
  readonly signUpCookie: string;
  readonly signInStatus: number;
  readonly signInCookie: string;
  readonly sessionEmail: string | null;
  readonly signOutStatus: number;
}

function post(origin: string, path: string, body: unknown, cookie?: string): Request {
  return new Request(`${origin}/__karst/auth${path}`, {
    method: "POST",
    headers: {
      host: new URL(origin).host,
      origin,
      "content-type": "application/json",
      ...(cookie === undefined ? {} : { cookie }),
    },
    body: JSON.stringify(body),
  });
}

function sessionLine(response: Response): string {
  return response.headers.getSetCookie().find((line) => line.includes(".session_token=")) ?? "";
}

async function attempt(auth: ProjectAuth, origin: string, email: string): Promise<Attempt> {
  const signUp = await auth.handle(
    post(origin, "/sign-up/email", { email, password: PASSWORD, name: email }),
    client(),
  );
  const signIn = await auth.handle(
    post(origin, "/sign-in/email", { email, password: PASSWORD }),
    client(),
  );
  const signInCookie = sessionLine(signIn);
  const pair = signInCookie.split(";", 1)[0]!;
  const session = await auth.handle(
    new Request(`${origin}/__karst/auth/get-session`, {
      headers: { host: new URL(origin).host, cookie: pair },
    }),
    client(),
  );
  const sessionBody = (await session.json()) as { user: { email: string } } | null;
  const signOut = await auth.handle(post(origin, "/sign-out", {}, pair), client());
  return {
    signUpStatus: signUp.status,
    signUpCookie: sessionLine(signUp),
    signInStatus: signIn.status,
    signInCookie,
    sessionEmail: sessionBody?.user.email ?? null,
    signOutStatus: signOut.status,
  };
}

const root = mkdtempSync(join(tmpdir(), "karst-auth-child-"));
const nodeEnvironment = process.env.NODE_ENV ?? null;
try {
  const plain = await openProjectAuth({
    stateDirectory: join(root, "plain"),
    signup: "open",
    writeTerminal: () => {},
  });
  await seedAdmin(plain);
  const hosts = [
    await attempt(plain, "http://192.168.1.50:4173", "first@example.test"),
    await attempt(plain, "http://lan-b.test:4173", "second@example.test"),
    await attempt(plain, "http://192.168.1.50:4173", "third@example.test"),
    await attempt(plain, "http://127.0.0.1:4173", "fourth@example.test"),
  ];
  plain.close();

  const secure = await openProjectAuth({
    stateDirectory: join(root, "secure"),
    advertisedOrigin: "https://app.example",
    signup: "open",
    writeTerminal: () => {},
  });
  await seedAdmin(secure, "admin@example.test", "https://app.example");
  const advertised = await attempt(secure, "https://app.example", "secure@example.test");
  secure.close();

  // The control: the library's own default, computed with no `useSecureCookies`. It proves this
  // process's import saw `NODE_ENV`, so the plain results above are the settings' doing.
  const { getCookies } = await import("better-auth/cookies");
  const libraryDefaultCookie = getCookies({}).sessionToken.name;

  process.stdout.write(
    JSON.stringify({
      nodeEnvironment,
      libraryDefaultCookie,
      plainPrefix: await storeCookiePrefix(join(root, "plain")),
      securePrefix: await storeCookiePrefix(join(root, "secure")),
      hosts,
      advertised,
      environmentAfter: {
        BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? null,
        BETTER_AUTH_TRUSTED_ORIGINS: process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? null,
        BETTER_AUTH_SECRETS: process.env.BETTER_AUTH_SECRETS ?? null,
        PUBLIC_BETTER_AUTH_URL: process.env.PUBLIC_BETTER_AUTH_URL ?? null,
        BASE_URL: process.env.BASE_URL ?? null,
        NODE_ENV: process.env.NODE_ENV ?? null,
      },
    }),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
