// Unified auth Stage 2 in Chrome: two signed-in users, a signed-out visitor and a forged header on
// one SSR app, over a real `karst start` and its real host child. Signing one user out closes only
// that user's live view. One start, one Chrome, a fresh context per user. The cases run in order on
// one service: the second continues from the first's sign-out.
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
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
import {
  addStreamMuxObserver,
  virtualStreams,
} from "../../browser-shell/test/helpers/stream-mux-observer";

const SIGNED_OUT = "null";
const REFRESH_STREAM = "/_server/query-refresh";
const WAIT_MS = 30_000;

const FILES: Readonly<Record<string, string>> = {
  "src/schema.tsx": `import { collection } from "karst/db";
export const Note = collection("note", { title: { type: "text", required: true } });
`,
  "src/operations.tsx": `import { currentUser } from "karst/auth";
import { find } from "karst/db";
import { GET } from "@solidjs/web/server-functions";

export const renderedUser = GET(async (): Promise<string> => {
  "use server";
  return currentUser()?.id ?? "null";
});

export async function askedUser(): Promise<string> {
  "use server";
  return currentUser()?.id ?? "null";
}

export const liveView = GET(async (): Promise<{ user: string; notes: readonly string[] }> => {
  "use server";
  const rows = await find({ collection: "note", select: { title: true }, sort: [{ title: "asc" }], limit: null });
  return { user: currentUser()?.id ?? "null", notes: rows.map((row) => row.title ?? "") };
});
`,
  "src/app.tsx": `import { Errored, Loading, createMemo, createSignal } from "solid-js";
import { action, createRouter, query, useAction } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { askedUser, liveView, renderedUser } from "./operations";

const rendered = query(renderedUser, "rendered-user");
const live = withLiveRefresh(query(liveView, "live-view"));
const ask = action(askedUser, "ask-user");

function Home() {
  const user = createMemo(() => rendered());
  const view = createMemo(() => live());
  const runAsk = useAction(ask);
  const [asked, setAsked] = createSignal("unasked");
  return <main>
    <button id="ask" onClick={async () => setAsked(await runAsk())}>Ask</button>
    <p id="asked-user">{asked()}</p>
    <Loading fallback={<p id="loading">Loading</p>}>
      <section>
        <p id="page-user">{user()}</p>
        <p id="live-user">{view().user}</p>
        <p id="notes">{view().notes.join(",") || "no notes"}</p>
      </section>
    </Loading>
  </main>;
}

function Guarded() {
  return <Errored fallback={(error: () => unknown) => <p id="app-error">{JSON.stringify(error())}</p>}><Home /></Errored>;
}

function Plain() {
  const user = createMemo(() => rendered());
  const [asked, setAsked] = createSignal("unasked");
  return <main>
    <button id="ask" onClick={async () => setAsked(await askedUser())}>Ask</button>
    <p id="asked-user">{asked()}</p>
    <Loading fallback={<p id="loading">Loading</p>}>
      <p id="page-user">{user()}</p>
    </Loading>
  </main>;
}

function GuardedPlain() {
  return <Errored fallback={(error: () => unknown) => <p id="app-error">{JSON.stringify(error())}</p>}><Plain /></Errored>;
}

const Router = createRouter({ routes: [
  { path: "/", component: Guarded },
  { path: "/plain", component: GuardedPlain },
] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`,
  "src/routes/api/me.ts": `import { currentUser } from "karst/auth";
function answer(event: { request: Request }) {
  return { user: currentUser(), headers: Object.fromEntries(event.request.headers) };
}
export function GET(event: { request: Request }) { return answer(event); }
export function POST(event: { request: Request }) { return answer(event); }
`,
  "src/routes/api/note.ts": `import { create } from "karst/db";
export async function POST(event: { request: Request }) {
  const title = new URL(event.request.url).searchParams.get("title") ?? "";
  await create({ collection: "note", data: { title } });
  return { created: title };
}
`,
};

let root: string;
let origin: string;
let browser: Browser;
let shutdown: () => void = () => undefined;
let ended: Promise<number>;
const output: string[] = [];
const errors: string[] = [];
const contexts: BrowserContext[] = [];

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
  root = await realpath(await mkdtemp(join(tmpdir(), "karst-auth-two-users-")));
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify({
      data: { database: { kind: "pglite" } },
      authoring: { nativeFilesystem: true },
      agent: { protocols: ["patch"] },
      routing: { directory: "src/routes", pages: "explicit" },
      delivery: { ssr: true },
      execution: { defaultExecutor: "esm" },
      auth: { enabled: true, signup: "open" },
    })}\n`,
  );
  await mkdir(join(root, "src/routes/api"), { recursive: true });
  await Promise.all(Object.entries(FILES).map(([path, text]) => writeFile(join(root, path), text)));
  const port = await reserveLoopbackPort();
  origin = `http://127.0.0.1:${String(port)}`;
  const stop = new Promise<void>((resolve) => {
    shutdown = resolve;
  });
  const started = new Promise<void>((resolve) => {
    ended = runStartCli(["--port", String(port)], {
      cwd: root,
      projectFs: nodeProjectRootFileSystem,
      controlChannel: nodeDuplexChannel,
      waitForShutdown: () => ({ wait: stop, cancel: () => undefined }),
      startProjectService: startTestService,
      io: {
        out: (line) => {
          output.push(line);
          if (line.startsWith("control: ")) resolve();
        },
        error: (line) => errors.push(line),
      },
      activityOutput: { colors: createColors(false) },
    });
    ended.catch(() => undefined);
  });
  // A start that ends or stalls before its `control:` line printed has its reason in its lines.
  const startLines = () => [...output, ...errors].join("\n");
  let stalled: NodeJS.Timeout | undefined;
  await Promise.race([
    started,
    ended.then((code) => {
      throw new Error(`karst start ended ${String(code)}:\n${startLines()}`);
    }),
    new Promise<never>((_, reject) => {
      stalled = setTimeout(
        () => reject(new Error(`karst start did not finish:\n${startLines()}`)),
        200_000,
      );
    }),
  ]);
  clearTimeout(stalled);
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
}, 240_000);

afterAll(async () => {
  await Promise.all(contexts.map((context) => context.close()));
  await browser?.close();
  shutdown();
  await ended;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
}, 60_000);

/** One context and page, with every refresh stream it opens watched from request to end. */
interface Visitor {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly pageErrors: string[];
  readonly consoleErrors: string[];
  readonly refused: string[];
  /** Every request this page sent, as `METHOD /path`. */
  readonly requests: string[];
}

async function visitor(headers?: Readonly<Record<string, string>>): Promise<Visitor> {
  const context = await browser.newContext(
    headers === undefined ? undefined : { extraHTTPHeaders: { ...headers } },
  );
  contexts.push(context);
  return tabOf(context);
}

/** A page in a context, which holds one browser's cookies. */
async function tabOf(context: BrowserContext): Promise<Visitor> {
  const page = await context.newPage();
  await addStreamMuxObserver(page);
  const requests: string[] = [];
  page.on("request", (request) =>
    requests.push(`${request.method()} ${new URL(request.url()).pathname}`),
  );
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const refused: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) refused.push(`${String(response.status())} ${response.url()}`);
  });
  return { context, page, pageErrors, consoleErrors, refused, requests };
}

/** The current document's refresh streams: virtual streams of its mux. */
const refreshStreams = async ({ page }: Visitor) => virtualStreams(page, REFRESH_STREAM);
/** The keys of the current document's open refresh streams. */
const openStreams = async (who: Visitor) =>
  (await refreshStreams(who)).filter((stream) => !stream.closed).map((stream) => stream.key);

/** Waits for visible text; on timeout it names what the page showed instead. */
async function shows(who: Visitor, selector: string, expected: string): Promise<void> {
  const element = who.page.locator(selector).first();
  const deadline = Date.now() + WAIT_MS;
  let seen: string | null = null;
  while (Date.now() < deadline) {
    seen = await element.textContent({ timeout: 1_000 }).catch(() => null);
    if (seen === expected) return;
    await who.page.waitForTimeout(50);
  }
  const fault = await who.page
    .locator("#app-error, [data-project-diagnostic]")
    .allTextContents()
    .catch(() => []);
  const application = await who.page
    .locator("[data-project-application]")
    .evaluate((element) => element.outerHTML.slice(0, 1_500))
    .catch(() => "<no application element>");
  throw new Error(
    `${selector} on ${who.page.url()} shows ${JSON.stringify(seen)}, not ${JSON.stringify(expected)}; ` +
      `faults ${JSON.stringify(fault)}; page errors ${JSON.stringify(who.pageErrors)}; ` +
      `console ${JSON.stringify(who.consoleErrors)}; refused ${JSON.stringify(who.refused)}; ` +
      `application ${JSON.stringify(application)}`,
  );
}

/** The document leaves `inert` when its application finished hydrating, so clicks reach handlers. */
function hydrated(who: Visitor) {
  return who.page.waitForFunction(
    () => document.querySelector("div[data-project-application]:not([inert])") !== null,
    undefined,
    { timeout: WAIT_MS },
  );
}

async function showsUser(who: Visitor, id: string): Promise<void> {
  await shows(who, "#page-user", id);
  await shows(who, "#live-user", id);
}

let lastSubmit = 0;
let submitRun = 0;
/**
 * The library's limiter admits 3 on these routes until 10 s pass with none, and every page here has
 * one address.
 */
async function underSignInLimit({ page }: Visitor): Promise<void> {
  const quiet = lastSubmit + 10_500 - Date.now();
  if (quiet <= 0) submitRun = 0;
  else if (submitRun === 3) {
    await page.waitForTimeout(quiet);
    submitRun = 0;
  }
  submitRun += 1;
  lastSubmit = Date.now();
}

/** Submits the sign-in page, which navigates to its `return` path, here `/`; answers that document. */
async function submitPassword(who: Visitor, email: string): Promise<string> {
  await underSignInLimit(who);
  const landed = who.page.waitForResponse((response) => response.url() === `${origin}/`);
  await who.page.fill('#password-form input[name="email"]', email);
  await who.page.fill('#password-form input[name="password"]', `a long password for ${email}`);
  await who.page.click("#password-submit");
  return (await landed).text();
}

/** The user the server wrote into a document's element. */
function rendered(html: string, id: "page-user" | "live-user"): string | undefined {
  return new RegExp(`id="${id}"[^>]*>([^<]*)<`, "u").exec(html)?.[1];
}

function expectRendered(html: string, user: string): void {
  expect(rendered(html, "page-user")).toBe(user);
  expect(rendered(html, "live-user")).toBe(user);
}

async function sessionUserId(page: Page): Promise<string> {
  const session = await page.evaluate(async () => {
    const response = await fetch("/__karst/auth/get-session");
    return (await response.json()) as { readonly user: { readonly id: string } };
  });
  return session.user.id;
}

async function sessionCookie(context: BrowserContext) {
  const cookies = await context.cookies();
  const session = cookies.find((row) => row.name.endsWith(".session_token"));
  if (session === undefined) throw new Error("no session cookie");
  return session;
}

interface EntryAnswer {
  readonly user: { readonly id: string; readonly name: string; readonly email: string } | null;
  readonly headers: Readonly<Record<string, string>>;
}

/** A same-origin request from the page itself, so the browser attaches its cookie and `Origin`. */
function entryFromPage(page: Page, method: "GET" | "POST") {
  return page.evaluate(async (verb) => {
    const response = await fetch("/api/me", { method: verb });
    return { status: response.status, body: (await response.json()) as unknown };
  }, method) as Promise<{ status: number; body: EntryAnswer }>;
}

let a: Visitor;
let b: Visitor;
let idA: string;

it("keeps two users apart on one app, and signing one out closes only that user's view", async () => {
  // The admin link creates A; open sign-up then admits B, both through the gateway's page. Each
  // user's proofs run on the document sign-in lands on, since a second one can hit the second case's fault.
  const link = output.find((line) => line.startsWith("admin link: "));
  expect(link).toBeDefined();
  a = await visitor();
  await a.page.goto(link!.slice("admin link: ".length));
  const documentA = await submitPassword(a, "a@example.test");
  idA = await sessionUserId(a.page);

  b = await visitor();
  await b.page.goto(`${origin}/__karst/sign-in`);
  await b.page.click('[data-mode="sign-up"]');
  const documentB = await submitPassword(b, "b@example.test");
  const idB = await sessionUserId(b.page);
  expect(idB).not.toBe(idA);

  // One URL, each user's own id: in the server's render, in the live view and in a `/_server` call.
  for (const [who, id, html] of [
    [a, idA, documentA],
    [b, idB, documentB],
  ] as const) {
    expectRendered(html, id);
    await showsUser(who, id);
    await hydrated(who);
    await who.page.click("#ask");
    await shows(who, "#asked-user", id);
    await expect
      .poll(async () => (await openStreams(who)).length, { timeout: WAIT_MS })
      .toBeGreaterThan(0);
  }

  // A signed-out visitor loads the same page as nobody.
  const signedOut = await visitor();
  const anonymous = await signedOut.page.goto(`${origin}/`);
  expect(anonymous!.status()).toBe(200);
  expectRendered(await anonymous!.text(), SIGNED_OUT);
  await showsUser(signedOut, SIGNED_OUT);

  // A client naming a user in the assertion's header acts as no one, in the page and the entry.
  const forged = await visitor({ "x-karst-user": idA });
  const forgedDocument = await forged.page.goto(`${origin}/`);
  expect(forgedDocument!.status()).toBe(200);
  expectRendered(await forgedDocument!.text(), SIGNED_OUT);
  await showsUser(forged, SIGNED_OUT);
  const forgedEntry = await entryFromPage(forged.page, "GET");
  expect(forgedEntry.status).toBe(200);
  expect(forgedEntry.body.user).toBeNull();
  expect(forgedEntry.body.headers).not.toHaveProperty("x-karst-user");

  // The entry runs as the cookie's user and never holds the session. A cookie of the app's own
  // still arrives, so the stripping removed only the login's.
  await a.context.addCookies([{ name: "app_cookie", value: "kept", url: origin }]);
  const session = await sessionCookie(a.context);
  for (const method of ["GET", "POST"] as const) {
    const answer = await entryFromPage(a.page, method);
    expect(answer.status).toBe(200);
    // Neither account typed a name, so each is stored empty; the email is the one signed up with.
    expect(answer.body.user).toEqual({ id: idA, name: "", email: "a@example.test" });
    expect(answer.body.headers).not.toHaveProperty("x-karst-user");
    expect(answer.body.headers.cookie).toBe("app_cookie=kept");
    expect(JSON.stringify(answer.body.headers)).not.toContain(session.value);
  }
  expect((await entryFromPage(b.page, "GET")).body.user).toEqual({
    id: idB,
    name: "",
    email: "b@example.test",
  });

  // A POST holding A's cookie with no `Origin`, a webhook's shape, runs as nobody. A cross-site one
  // is refused before any handler, so it cannot run as A either.
  const entry = `${origin}/api/me`;
  const webhook = await a.context.request.post(entry);
  expect(webhook.status()).toBe(200);
  expect(((await webhook.json()) as EntryAnswer).user).toBeNull();
  const crossSite = await a.context.request.post(entry, {
    headers: { origin: "http://elsewhere.test" },
  });
  expect(crossSite.status()).toBe(403);

  // A signs out from their open page: no navigation, and the live view refetches as nobody.
  const liveA = await openStreams(a);
  const liveB = await openStreams(b);
  const openedByB = (await refreshStreams(b)).length;
  const signOut = await a.page.evaluate(
    async () => (await fetch("/__karst/auth/sign-out", { method: "POST" })).status,
  );
  expect(signOut).toBe(200);
  await shows(a, "#live-user", SIGNED_OUT);
  await shows(a, "#page-user", SIGNED_OUT);
  expect(a.page.url()).toBe(`${origin}/`);
  const stillOpenA = await openStreams(a);
  expect(liveA.some((key) => !stillOpenA.includes(key))).toBe(true);

  // B's stream never ended and no new one opened: only A's binding closed.
  expect(await openStreams(b)).toEqual(liveB);
  expect(await refreshStreams(b)).toHaveLength(openedByB);
  await shows(b, "#live-user", idB);

  // Only a refresh on B's standing stream can bring this note, which nothing in B's page wrote.
  const note = await signedOut.context.request.post(`${origin}/api/note?title=after-sign-out`);
  expect(note.status()).toBe(200);
  await shows(b, "#notes", "after-sign-out");
  await shows(b, "#live-user", idB);
  await shows(a, "#notes", "after-sign-out");
  await shows(a, "#live-user", SIGNED_OUT);

  // A reload's document renders signed out on the server, so the old lease shows nothing. B's still
  // renders as B.
  const reloaded = await a.page.reload();
  const reloadedHtml = await reloaded!.text();
  expectRendered(reloadedHtml, SIGNED_OUT);
  expect(reloadedHtml).not.toContain(idA);
  const stillB = await b.context.request.get(`${origin}/`);
  expectRendered(await stillB.text(), idB);
  expect((await entryFromPage(b.page, "GET")).body.user).toEqual({
    id: idB,
    name: "",
    email: "b@example.test",
  });

  expect(b.pageErrors).toEqual([]);
  expect(signedOut.pageErrors).toEqual([]);
  expect(forged.pageErrors).toEqual([]);
  expect(errors).toEqual([]);
}, 180_000);

// With cached modules a reload hydrates while its stream is still arriving, and a live query must
// survive that. The first case's reload proves the server's half.
it("hydrates the signed-out document a reload served", async () => {
  await showsUser(a, SIGNED_OUT);
  await hydrated(a);
  expect((await entryFromPage(a.page, "GET")).body.user).toBeNull();
  expect(a.pageErrors).toEqual([]);
  expect(await a.page.locator("[data-project-diagnostic]").count()).toBe(0);
}, 60_000);

/** Signs this browser up as a new user through the gateway's page, in `who`; answers the id. */
async function signUp(who: Visitor, email: string): Promise<string> {
  await who.page.goto(`${origin}/__karst/sign-in`);
  await who.page.click('[data-mode="sign-up"]');
  await submitPassword(who, email);
  return sessionUserId(who.page);
}

/**
 * One browser, signed in, with a tab on a page whose one query is not live, so nothing but the
 * page's own signal can refresh it. `kept` proves that tab's document is never replaced.
 */
async function openTab(email: string) {
  const other = await visitor();
  const id = await signUp(other, email);
  const tab = await tabOf(other.context);
  await tab.page.goto(`${origin}/plain`);
  await shows(tab, "#page-user", id);
  await hydrated(tab);
  await tab.page.evaluate(() => {
    (window as { kept?: boolean }).kept = true;
  });
  return { other, tab, id };
}

const queryReads = ({ requests }: Visitor) =>
  requests.filter((row) => row.startsWith("GET /_server/")).length;

/** Long enough for a second refetch to have started, had one been coming. */
const settle = ({ page }: Visitor) => page.waitForTimeout(750);

async function expectSameDocument({ page, pageErrors, requests }: Visitor): Promise<void> {
  expect(await page.evaluate(() => (window as { kept?: boolean }).kept)).toBe(true);
  expect(requests).not.toContain("GET /__karst/auth/get-session");
  expect(pageErrors).toEqual([]);
}

function focus({ page }: Visitor) {
  return page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
  });
}

it("refetches once on the first response that shows another user, with no reload", async () => {
  const { other, tab, id } = await openTab("c@example.test");
  const reads = queryReads(tab);

  const next = await signUp(other, "d@example.test");
  expect(next).not.toBe(id);
  await settle(tab);
  await shows(tab, "#page-user", id);

  await tab.page.click("#ask");
  await shows(tab, "#asked-user", next);
  await shows(tab, "#page-user", next);
  await settle(tab);
  expect(queryReads(tab)).toBe(reads + 1);
  await expectSameDocument(tab);
}, 60_000);

it("refetches an idle page once after its own code signs in or out through a fetch", async () => {
  const email = "e@example.test";
  const { tab, id } = await openTab(email);
  const reads = queryReads(tab);

  const out = await tab.page.evaluate(
    async () => (await fetch("/__karst/auth/sign-out", { method: "POST" })).status,
  );
  expect(out).toBe(200);
  await shows(tab, "#page-user", SIGNED_OUT);
  await settle(tab);
  expect(queryReads(tab)).toBe(reads + 1);

  const back = await tab.page.evaluate(
    async (body) =>
      (
        await fetch("/__karst/auth/sign-in/email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        })
      ).status,
    JSON.stringify({ email, password: `a long password for ${email}` }),
  );
  expect(back).toBe(200);
  await shows(tab, "#page-user", id);
  await settle(tab);
  expect(queryReads(tab)).toBe(reads + 2);
  await expectSameDocument(tab);
}, 60_000);

// Headless Chrome keeps every tab visible and focused, so this dispatches the event a real return
// to the tab fires. What it proves is the page's answer to that event.
it("refetches an idle page when it regains focus after another tab changed the user", async () => {
  const { other, tab, id } = await openTab("f@example.test");
  const reads = queryReads(tab);

  await focus(tab);
  await expect.poll(() => tab.requests).toContain("GET /__karst/auth/user-tag");
  await settle(tab);
  expect(queryReads(tab)).toBe(reads);
  await shows(tab, "#page-user", id);

  const next = await signUp(other, "g@example.test");
  await focus(tab);
  await shows(tab, "#page-user", next);
  await settle(tab);
  expect(queryReads(tab)).toBe(reads + 1);

  // The other tab's own code signs out; it has no query that could tell this one.
  await other.page.evaluate(() => fetch("/__karst/auth/sign-out", { method: "POST" }));
  await focus(tab);
  await shows(tab, "#page-user", SIGNED_OUT);
  await settle(tab);
  expect(queryReads(tab)).toBe(reads + 2);
  await expectSameDocument(tab);
}, 60_000);
