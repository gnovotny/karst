// Unified auth Stage 1 in Chrome's real DOM, through a real `karst start --host 0.0.0.0` reached at a
// non-loopback name. Chrome treats `lan-a.test` as not potentially trustworthy, so a `Secure` cookie
// would be dropped exactly as on a LAN address: the session surviving these steps is the proof that
// `NODE_ENV` and the plain-HTTP origin do not decide the cookie. One start and one restart.
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { nodeProjectRootFileSystem, type ValidatedProjectRoot } from "@karst/project-service";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import {
  startNodeProjectService,
  type StartNodeProjectServiceInput,
} from "@karst/project-service/node-project-service";
import { nodeDuplexChannel } from "@karst/os/node";
import { runStartCli } from "../src/project/commands.js";
import { createColors } from "../src/project/dev-output.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "../../project-service/test/project-dependencies-fixture";

const ADMIN = { email: "admin@example.test", password: "a long admin password" };
const GATE_LINE = "auth: gates Studio, chats and control routes by role";

let root: string;
let port: number;
let origin: string;
let browser: Browser;
let shutdown: () => void = () => undefined;
let ended: Promise<number>;
const output: string[] = [];
const errors: string[] = [];
const contexts: BrowserContext[] = [];

const readyWaiters: (() => void)[] = [];
let startupBlocks = 0;
const ready = (count: number) =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (startupBlocks >= count) resolve();
      else readyWaiters.push(check);
    };
    check();
  });

async function startTestService(found: ValidatedProjectRoot, input: StartNodeProjectServiceInput) {
  await installTestReleasePackages(found.root);
  const installed = await installTestDependencies(found.root);
  return startNodeProjectService(found, input, {
    projectDependencies: installed,
    installedRuntimePackageRoot: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,
    serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
    pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
    localProcessReadinessTimeoutMs:
      TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,
  });
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "karst-auth-browser-")));
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify({
      data: { database: { kind: "pglite" } },
      authoring: { nativeFilesystem: true },
      agent: { protocols: ["patch"] },
      routing: { directory: "src/routes", pages: "explicit" },
      auth: { enabled: true },
    })}\n`,
  );
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "src/app.tsx"),
    "export default function App() { return <main>Served app</main>; }\n",
  );
  port = await reserveLoopbackPort();
  origin = `http://lan-a.test:${String(port)}`;
  const wait = new Promise<void>((resolve) => {
    shutdown = resolve;
  });
  ended = runStartCli(["--port", String(port), "--host", "0.0.0.0"], {
    cwd: root,
    projectFs: nodeProjectRootFileSystem,
    controlChannel: nodeDuplexChannel,
    waitForShutdown: () => ({ wait, cancel: () => undefined }),
    startProjectService: startTestService,
    io: {
      out: (line) => {
        output.push(line);
        if (!line.startsWith("control: ")) return;
        startupBlocks += 1;
        for (const waiter of readyWaiters.splice(0)) waiter();
      },
      error: (line) => errors.push(line),
    },
    activityOutput: { colors: createColors(false) },
  });
  ended.catch(() => undefined);
  await ready(1);
  browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--no-sandbox", "--host-resolver-rules=MAP lan-a.test 127.0.0.1"],
  });
}, 240_000);

afterAll(async () => {
  await Promise.all(contexts.map((context) => context.close()));
  await browser?.close();
  shutdown();
  await ended;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
}, 60_000);

async function visitor(): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  contexts.push(context);
  return { context, page: await context.newPage() };
}

/** `get-session` from inside the page, as the page's own script would read it. */
function getSession(page: Page) {
  return page.evaluate(async () => {
    const response = await fetch("/__karst/auth/get-session");
    return { status: response.status, body: (await response.json()) as unknown };
  });
}

async function sessionCookies(context: BrowserContext) {
  return (await context.cookies()).filter((cookie) => cookie.name.endsWith(".session_token"));
}

async function fillAndSubmit(page: Page, account: typeof ADMIN) {
  await page.fill('#password-form input[name="email"]', account.email);
  await page.fill('#password-form input[name="password"]', account.password);
  await page.click("#password-submit");
  // After success the page navigates to the validated `return`, here `/`.
  await page.waitForURL(`${origin}/`);
  await page.waitForLoadState("load");
}

it("completes admin link, sign-up, sign-out, sign-in and restart on a plain-HTTP LAN name", async () => {
  // 1. The link `start` printed, on the wildcard bind's loopback origin.
  const links = output.filter((line) => line.startsWith("admin link: "));
  expect(links).toHaveLength(1);
  const printed = new URL(links[0]!.slice("admin link: ".length));
  expect(printed.origin).toBe(`http://127.0.0.1:${String(port)}`);
  const token = printed.searchParams.get("invite")!;
  expect(token.length).toBeGreaterThan(20);
  expect(output).toContain(GATE_LINE);
  expect(output.indexOf(GATE_LINE)).toBeLessThan(
    output.findIndex((line) => line.startsWith("control: ")),
  );
  const adminLink = `${origin}${printed.pathname}${printed.search}`;

  // 2. The URL loses the token, and the page offers password sign-up.
  const { context, page } = await visitor();
  await page.goto(adminLink);
  expect(page.url()).toBe(`${origin}/__karst/sign-in`);
  expect(await page.textContent("body")).toContain("Admin link accepted");
  expect(await page.textContent("#password-submit")).toBe("Create account");

  // 3. Sign-up: the session cookie is HttpOnly, not Secure, and named with the store's prefix.
  await fillAndSubmit(page, ADMIN);
  const [cookie, ...others] = await sessionCookies(context);
  expect(others).toEqual([]);
  expect(cookie!.name).toMatch(/^karst-[0-9a-f]{12}\.session_token$/u);
  expect(cookie!.httpOnly).toBe(true);
  expect(cookie!.secure).toBe(false);
  expect(await page.evaluate(() => document.cookie)).not.toContain("session_token");
  expect((await context.cookies()).filter((row) => row.name.endsWith("invite"))).toEqual([]);
  const session = await getSession(page);
  expect(session.status).toBe(200);
  const body = session.body as {
    readonly token?: unknown;
    readonly session: { readonly token?: unknown };
    readonly user: { readonly email: string };
  };
  expect(body.user.email).toBe(ADMIN.email);
  expect(body).not.toHaveProperty("token");
  expect(body.session).not.toHaveProperty("token");

  // 4. Sign-out from the page: no session, and the cookie is gone.
  const signedOut = await page.evaluate(
    async () => (await fetch("/__karst/auth/sign-out", { method: "POST" })).status,
  );
  expect(signedOut).toBe(200);
  expect((await getSession(page)).body).toBeNull();
  expect(await sessionCookies(context)).toEqual([]);

  // 5. Sign-in through the page's form.
  await page.goto(`${origin}/__karst/sign-in`);
  expect(await page.textContent("#password-submit")).toBe("Sign in");
  await fillAndSubmit(page, ADMIN);
  expect(((await getSession(page)).body as { user: { email: string } }).user.email).toBe(
    ADMIN.email,
  );
  expect(await sessionCookies(context)).toHaveLength(1);

  // A second visitor with no invite cannot sign up.
  const second = await visitor();
  await second.page.goto(`${origin}/__karst/sign-in`);
  const refused = await second.page.evaluate(async () => {
    const response = await fetch("/__karst/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "visitor@example.test",
        password: "a long visitor password",
        name: "Visitor",
      }),
    });
    return { status: response.status, body: (await response.json()) as { code?: string } };
  });
  expect([refused.status, refused.body.code]).toEqual([403, "KST_SIGN_UP_REFUSED"]);
  expect(await sessionCookies(second.context)).toEqual([]);

  // 6. Restart: the session survives, the used link refuses, and no new link prints.
  const html = await page.evaluate(async () => (await fetch("/")).text());
  const { browserClientId } = JSON.parse(
    /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)![1]!,
  ) as { readonly browserClientId: string };
  const restart = await page.evaluate(async (client) => {
    const response = await fetch("/__karst/project/restart", {
      method: "POST",
      headers: { "content-type": "application/json", "x-karst-project-client": client },
      body: JSON.stringify({ endRuns: false }),
    });
    return response.status;
  }, browserClientId);
  expect(restart).toBe(202);
  // The open app reloads itself once the restarted service answers; leave it first, so that
  // reload cannot interrupt the next navigation.
  await page.goto("about:blank");
  await ready(2);
  expect(output.filter((line) => line.startsWith("admin link: "))).toHaveLength(1);
  expect(output.filter((line) => line === GATE_LINE)).toHaveLength(2);
  await page.goto(`${origin}/__karst/sign-in`);
  expect(((await getSession(page)).body as { user: { email: string } }).user.email).toBe(
    ADMIN.email,
  );
  const stale = await second.page.goto(adminLink);
  expect(stale!.status()).toBe(400);
  expect(await second.page.textContent("#notice")).toContain("KST_INVITE_LINK_INVALID");
  expect(await sessionCookies(second.context)).toEqual([]);

  // The token reached only the terminal.
  const logDirectory = join(root, ".karst/logs");
  const logTexts = await Promise.all(
    (await readdir(logDirectory, { recursive: true })).map((name) =>
      readFile(join(logDirectory, name), "utf8").catch(() => ""),
    ),
  );
  expect(logTexts.join("\n")).not.toContain(token);
  expect(errors).toEqual([]);
}, 240_000);
