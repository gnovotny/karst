// Unified auth Stage 3 in Chrome: the gate on the assembled product. A real `karst start --host
// 0.0.0.0`, reached at a non-loopback name, with its host child, the real Helm panel and a real Pi on a
// scripted model. A signed-out visitor and a no-role account get the app and no Helm; an author gets Helm and a
// chat whose agent turn edits the app; only an admin changes secrets and roles; a role change or
// revocation ends the person's open stream and meets the gate on reconnect. One start, one Chrome, a
// fresh context per person. The cases run in order on one service, each continuing from the last.
//
// The model is scripted because a real provider costs money: this proves the gate admits the whole
// authoring path, not what a live model writes. Lower layers own the matrix of routes and roles
// (`project-route-gate`), the refusals' wording and the panel's reducers.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, BrowserContext, Locator, Page, Request } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startAuthProject, type AuthProject } from "./helpers/auth-project-start.js";
import { classifyRoute } from "../../project-service/src/project-route-gate.js";
import {
  addStreamMuxObserver,
  streamMuxOpensOf,
  virtualStreams,
} from "../../browser-shell/test/helpers/stream-mux-observer.js";
import {
  cleanupSurfaces,
  embeddedPanel,
  failFastOn,
  openTab,
  sendPrompt,
  startConversationProvider,
  surfacesFixture,
  untilReply,
  type ConversationProvider,
  type PwBrowser,
  type SurfacesFixture,
  type Tab,
} from "../../project-service/test/helpers/program-surfaces.js";

const LAN_NAME = "lan-a.test";
const WAIT_MS = 60_000;
const SIGNED_OUT_ANSWER = { status: 401, code: "KST_SIGN_IN_REQUIRED" };
const EVENTS = "/__karst/conversations/events";
const ATTACHMENT_STATUS = "/__karst/project/attachment-status";
/** Marks a request this test made itself, so the page's own traffic stays readable. */
const PROBE_HEADER = "x-gate-probe";

const TITLE_BEFORE = "Before the agent";
const TITLE_AFTER = "After the agent";
const AGENT_PROMPT = "Retitle the application.";
const AGENT_REPLY = "The application has its new title.";

// Client-rendered, so no reload here hydrates a live query (KST_QUERY_PRODUCER_INVARIANT_BROKEN has its own fix and test).
const FILES: Readonly<Record<string, string>> = {
  "src/schema.tsx": `import { collection } from "karst/db";
export const Note = collection("note", { title: { type: "text", required: true } });
`,
  "src/operations.tsx": `import { find } from "karst/db";
import { GET } from "@solidjs/web/server-functions";

export const liveNotes = GET(async (): Promise<readonly string[]> => {
  "use server";
  const rows = await find({ collection: "note", select: { title: true }, sort: [{ title: "asc" }], limit: null });
  return rows.map((row) => row.title ?? "");
});
`,
  "src/app.tsx": `import { Errored, Loading, createMemo } from "solid-js";
import { createRouter, query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { liveNotes } from "./operations";

const notes = withLiveRefresh(query(liveNotes, "live-notes"));

function Home() {
  const view = createMemo(() => notes());
  return <main>
    <h1 id="app-title">${TITLE_BEFORE}</h1>
    <Loading fallback={<p id="loading">Loading</p>}>
      <p id="notes">{view().join(",") || "no notes"}</p>
    </Loading>
  </main>;
}

function Guarded() {
  return <Errored fallback={(error: () => unknown) => <p id="app-error">{JSON.stringify(error())}</p>}><Home /></Errored>;
}

const Router = createRouter({ routes: [{ path: "/", component: Guarded }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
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
let port: number;
let origin: string;
let browser: Browser;
let provider: ConversationProvider;
let fixture: SurfacesFixture;
let project: AuthProject | undefined;
let output: readonly string[];
let errors: readonly string[];
const contexts: BrowserContext[] = [];

beforeAll(async () => {
  provider = await startConversationProvider([
    {
      prompt: AGENT_PROMPT,
      steps: [
        {
          kind: "call",
          name: "source_edit",
          arguments: {
            target: { kind: "project" },
            files: [
              {
                kind: "replace",
                path: "src/app.tsx",
                replacements: [{ oldText: TITLE_BEFORE, newText: TITLE_AFTER }],
              },
            ],
          },
          expectResult: (result) => expect(result.status, JSON.stringify(result)).toBe("saved"),
        },
        { kind: "text", chunks: [AGENT_REPLY] },
      ],
    },
  ]);
  failFastOn(() => provider.failure);
  fixture = await surfacesFixture(FILES, {
    agent: { protocols: ["source-edit"] },
    routing: { directory: "src/routes", pages: "explicit" },
    execution: { defaultExecutor: "esm" },
    auth: { enabled: true, signup: "invite" },
  });
  project = await startAuthProject({ fixture, provider, lanName: LAN_NAME });
  ({ root, port, origin, browser, output, errors } = project);
}, 240_000);

afterAll(async () => {
  await Promise.all(contexts.map((context) => context.close()));
  await project?.stop();
  await provider?.close();
  await cleanupSurfaces();
  failFastOn(undefined);
}, 120_000);

// ---- a person in their own browser context ----

interface Person {
  readonly context: BrowserContext;
  readonly tab: Tab;
  readonly page: Page;
  readonly requests: Request[];
  readonly answers: Reply[];
  readonly documents: string[];
}

interface Reply {
  readonly path: string;
  readonly status: number;
  /** This test asked, rather than the page's own code. */
  readonly probe: boolean;
}

const pathOf = (url: string) => new URL(url).pathname;

/** A fresh context whose whole traffic is recorded, from its first navigation to `url`. */
async function person(url: string): Promise<Person> {
  const context = await browser.newContext();
  contexts.push(context);
  const requests: Request[] = [];
  const answers: Reply[] = [];
  const documents: string[] = [];
  await addStreamMuxObserver(context);
  context.on("request", (request) => requests.push(request));
  context.on("response", (response) => {
    answers.push({
      path: pathOf(response.url()),
      status: response.status(),
      probe: response.request().headers()[PROBE_HEADER] !== undefined,
    });
    if (response.request().resourceType() === "document" && pathOf(response.url()) === "/")
      void response.text().then(
        (text) => documents.push(text),
        () => undefined,
      );
  });
  const opener = { newPage: () => context.newPage() } as unknown as PwBrowser;
  const tab = await openTab(opener, url);
  return {
    context,
    tab,
    page: tab.page as unknown as Page,
    requests,
    answers,
    documents,
  };
}

/**
 * Requests the page made on its own to a route that holds for a role: Helm's channel among them. A
 * virtual stream counts as its inner path, where its control POST opens it.
 */
const heldTraffic = (who: Person) =>
  who.requests
    .filter((request) => request.headers()[PROBE_HEADER] === undefined)
    .flatMap((request) => [
      pathOf(request.url()),
      ...streamMuxOpensOf(request).map((open) => open.path),
    ])
    .filter((path) => classifyRoute(path).requires !== "none");

/** A no-role account's page reports its status (unified auth T27); anything else it holds would be Helm's. */
const plainHeldTraffic = (who: Person) =>
  heldTraffic(who).filter((path) => path !== ATTACHMENT_STATUS);

/** The current document's open conversations event streams, by virtual stream key. */
const openEventStreams = async (who: Person) =>
  (await virtualStreams(who.page, EVENTS))
    .filter((stream) => !stream.closed)
    .map((stream) => stream.key);

/** Whether every one of `keys` has closed in the current document. */
const eventStreamsClosed = async (who: Person, keys: readonly string[]) => {
  const closed = new Set(
    (await virtualStreams(who.page, EVENTS))
      .filter((stream) => stream.closed)
      .map((stream) => stream.key),
  );
  return keys.every((key) => closed.has(key));
};

/** What the page's own code was answered on `path`. */
const pageAnswers = (who: Person, path: string) =>
  who.answers.filter((row) => row.path === path && !row.probe).map((row) => row.status);

/** The head statuses the current document's conversations event streams were answered. */
const eventAnswers = async (who: Person) =>
  (await virtualStreams(who.page, EVENTS)).flatMap((stream) =>
    stream.status === undefined ? [] : [stream.status],
  );

interface Answer {
  readonly status: number;
  // The bodies are several protocols' JSON; each assertion names what it reads.
  readonly body: any;
}

/** A same-origin request from inside the page, so the browser attaches its cookie and `Origin`. */
function call(who: Person, method: string, path: string, body?: unknown): Promise<Answer> {
  return who.page.evaluate(
    async ([verb, at, payload, probe]) => {
      const headers: Record<string, string> = {
        [probe as string]: "1",
        "x-karst-project-client":
          document.documentElement.getAttribute("data-project-client") ?? "",
      };
      if (payload !== undefined) headers["content-type"] = "application/json";
      const response = await fetch(at as string, {
        method: verb as string,
        headers,
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      const text = await response.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* a plain-text refusal stays as its text */
      }
      return { status: response.status, body: parsed };
    },
    [method, path, body, PROBE_HEADER] as const,
  );
}

const accountsCommand = (who: Person, command: Record<string, unknown>) =>
  call(who, "POST", "/__karst/accounts/commands", command);

const sessionUser = async (who: Person) =>
  (await call(who, "GET", "/__karst/auth/get-session")).body as {
    readonly user: { readonly id: string };
  } | null;

async function sessionCookie(who: Person): Promise<string | undefined> {
  const cookies = await who.context.cookies();
  return cookies.find((row) => row.name.endsWith(".session_token"))?.value;
}

/** The bootstrap of the last document the context received for `/`. */
function bootstrapOf(html: string): { readonly helmWithheld?: unknown } {
  const carrier = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html);
  if (carrier === null) throw new Error(`no bootstrap in ${html.slice(0, 400)}`);
  return JSON.parse(carrier[1]!) as { readonly helmWithheld?: unknown };
}

async function lastDocument(who: Person, count: number): Promise<string> {
  await expect.poll(() => who.documents.length, { timeout: WAIT_MS }).toBeGreaterThanOrEqual(count);
  return who.documents.at(-1)!;
}

/** Submits the sign-in page, which navigates to `/`. */
async function submitPassword(who: Person, email: string): Promise<void> {
  await who.page.fill('#password-form input[name="email"]', email);
  await who.page.fill('#password-form input[name="password"]', `a long password for ${email}`);
  await who.page.click("#password-submit");
  await who.page.waitForURL(`${origin}/`);
}

const showsApp = (who: Person, title: string) => who.tab.untilText("#app-title", title, WAIT_MS);

const helmInPage = (who: Person) =>
  who.page.evaluate(() => ({
    mark: document.documentElement.hasAttribute("data-helm-withheld"),
    panels: document.querySelectorAll(
      "[data-helm], [data-helm-panel], [data-helm-standalone], [data-settings-panel]",
    ).length,
    channel: Object.getOwnPropertySymbols(globalThis).filter((symbol) =>
      symbol.description?.startsWith("karst.helm.page-channel"),
    ).length,
  }));

/** The document, the shell's mark and the page all agree this person has no Helm. */
async function expectNoHelm(who: Person): Promise<void> {
  expect(bootstrapOf(await lastDocument(who, 1)).helmWithheld).toBe(true);
  expect(await helmInPage(who)).toEqual({ mark: true, panels: 0, channel: 0 });
}

/** The newest document has Helm's bytes, and the panel's link to the service is open. */
async function expectHelm(who: Person, documents: number): Promise<void> {
  expect(bootstrapOf(await lastDocument(who, documents))).not.toHaveProperty("helmWithheld");
  await embeddedPanel(who.tab);
  const seen = await helmInPage(who);
  expect(seen.mark).toBe(false);
  expect(seen.panels).toBeGreaterThan(0);
  expect(seen.channel).toBe(1);
}

// ---- what a role may not do ----

interface Probe {
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
  readonly requires: "authenticated" | "author" | "admin";
}

/** Each is a request its handler would act on, so a gate that let one through changes something. */
function probes(input: { readonly basis: string; readonly userId: string }): readonly Probe[] {
  return [
    {
      name: "development chat",
      method: "POST",
      path: "/__karst/conversations",
      body: { id: "gate-probe-helm", kind: "helm" },
      requires: "author",
    },
    {
      name: "conversation list",
      method: "GET",
      path: "/__karst/conversations",
      requires: "authenticated",
    },
    { name: "settings", method: "GET", path: "/__karst/settings", requires: "author" },
    {
      name: "history",
      method: "POST",
      path: "/__karst/history/commands",
      body: { kind: "read_history", query: { kind: "status" } },
      requires: "author",
    },
    {
      name: "secrets",
      method: "POST",
      path: "/__karst/secrets/commands",
      body: {
        kind: "set",
        basis: input.basis,
        changes: [{ name: "GATE_PROBE", value: "written" }],
      },
      requires: "admin",
    },
    {
      name: "restart",
      method: "POST",
      path: "/__karst/project/restart",
      body: { endRuns: false },
      requires: "admin",
    },
    {
      name: "accounts",
      method: "POST",
      path: "/__karst/accounts/commands",
      body: { kind: "set-role", userId: input.userId, role: "admin" },
      requires: "admin",
    },
  ];
}

function refusal(answer: Answer) {
  return { status: answer.status, code: answer.body?.code as unknown };
}

async function expectSignedOutRefused(who: Person, rows: readonly Probe[]): Promise<void> {
  for (const row of rows) {
    const answer = await call(who, row.method, row.path, row.body);
    expect([row.name, refusal(answer)]).toEqual([row.name, SIGNED_OUT_ANSWER]);
  }
}

async function expectRoleRefused(who: Person, rows: readonly Probe[]): Promise<void> {
  for (const row of rows) {
    const answer = await call(who, row.method, row.path, row.body);
    expect([row.name, refusal(answer)]).toEqual([
      row.name,
      { status: 403, code: "KST_ROLE_REQUIRED" },
    ]);
    expect([row.name, answer.body.repair.params.role]).toEqual([row.name, row.requires]);
  }
}

/** What the probes would have changed, read as the admin. */
async function effects(admin: Person) {
  const [accounts, conversations, secrets] = await Promise.all([
    accountsCommand(admin, { kind: "status" }),
    call(admin, "GET", "/__karst/conversations"),
    call(admin, "POST", "/__karst/secrets/commands", { kind: "status" }),
  ]);
  return {
    roles: (accounts.body.accounts as { id: string; role: string }[]).map(({ id, role }) => ({
      id,
      role,
    })),
    conversations: (conversations.body.sessions as { id: string }[]).map(({ id }) => id).sort(),
    digest: secrets.body.digest as string,
    names: secrets.body.names as string[],
    restarts: project!.startBlocks(),
  };
}

// ---- the admin's panel ----

/** Helm starts closed in a fresh tab: opens it from the dock's Studio button or the launcher. */
async function openStudio(page: Page): Promise<void> {
  if (await page.locator('[data-helm-tab="providers"]').isVisible()) return;
  await page
    .locator(
      '[data-helm-dock-place]:not([data-helm-standalone]) [data-helm-dock-action="studio"], [data-helm-shell-action="open"]',
    )
    .first()
    .click();
}

async function openAccounts(admin: Person): Promise<void> {
  await openStudio(admin.page);
  await admin.page.locator('[data-helm-tab="providers"]').click();
  await admin.page.locator("[data-accounts]").waitFor({ timeout: WAIT_MS });
}

/**
 * Chooses `label` in a panel role select: the select is the catalog's Kobalte Select, a trigger
 * button whose options open in a listbox portalled to the body.
 */
async function chooseRole(page: Page, trigger: Locator, label: string): Promise<void> {
  await trigger.click();
  const option = page.getByRole("option", { name: label, exact: true });
  await option.click();
  await option.waitFor({ state: "detached", timeout: WAIT_MS });
}

/** An invite made in the panel: the link it shows once, against the page's own origin. */
async function inviteThroughPanel(admin: Person, role: "no role" | "author"): Promise<string> {
  await chooseRole(admin.page, admin.page.getByRole("button", { name: "Invite role" }), role);
  await admin.page.locator('[data-accounts-action="create-invite"]').click();
  const shown = admin.page.getByLabel("Invite link");
  await shown.waitFor({ timeout: WAIT_MS });
  const link = await shown.inputValue();
  await admin.page.locator('[data-accounts-action="dismiss-invite"]').click();
  await shown.waitFor({ state: "detached", timeout: WAIT_MS });
  return link;
}

/** Sets a role in the panel; its select's reply is the panel's new state. */
async function setRoleInPanel(admin: Person, userId: string, role: string): Promise<void> {
  const select = admin.page.locator(`[data-accounts-account="${userId}"] [data-accounts-role]`);
  const answered = admin.page.waitForResponse(
    (response) => pathOf(response.url()) === "/__karst/accounts/commands",
  );
  await chooseRole(admin.page, select, role);
  expect((await answered).status()).toBe(200);
}

async function roleOf(admin: Person, userId: string): Promise<string | null | undefined> {
  const { body } = await accountsCommand(admin, { kind: "status" });
  return (body.accounts as { id: string; role: string | null }[]).find((row) => row.id === userId)
    ?.role;
}

let admin: Person;
let plain: Person;
let author: Person;
let visitor: Person;
let adminId: string;
let plainId: string;
let authorId: string;

it("start prints the admin link and the statement, and the admin gets Helm through the link", async () => {
  const links = output.filter((line) => line.startsWith("admin link: "));
  expect(links).toHaveLength(1);
  expect(output).toContain("auth: gates Studio, chats and control routes by role");
  expect(
    output.some(
      (line) =>
        line.startsWith("access rules: bind") &&
        line.endsWith("; no access: note; none declares access"),
    ),
  ).toBe(true);
  expect(output.some((line) => line.startsWith("programs:"))).toBe(false);

  const printed = new URL(links[0]!.slice("admin link: ".length));
  admin = await person(`${origin}${printed.pathname}${printed.search}`);
  expect(await admin.page.textContent("#password-submit")).toBe("Create account");
  await submitPassword(admin, "admin@example.test");
  await showsApp(admin, TITLE_BEFORE);
  await expectHelm(admin, 1);
  adminId = (await sessionUser(admin))!.user.id;
}, 240_000);

it("the admin's invites make a no-role account and an author, through the panel", async () => {
  await openAccounts(admin);
  const plainLink = await inviteThroughPanel(admin, "no role");
  const authorLink = await inviteThroughPanel(admin, "author");
  expect(new URL(plainLink).origin).toBe(origin);

  plain = await person(plainLink);
  expect(pathOf(plain.page.url())).toBe("/__karst/sign-in");
  await submitPassword(plain, "plain@example.test");
  plainId = (await sessionUser(plain))!.user.id;

  author = await person(authorLink);
  await submitPassword(author, "author@example.test");
  authorId = (await sessionUser(author))!.user.id;

  const { body } = await accountsCommand(admin, { kind: "status" });
  expect(
    (body.accounts as { email: string; role: string | null }[]).map(({ email, role }) => [
      email,
      role,
    ]),
  ).toEqual([
    ["admin@example.test", "admin"],
    ["plain@example.test", null],
    ["author@example.test", "author"],
  ]);

  // The panel reads accounts when it mounts, and the two new ones must be in it for the later cases.
  await admin.page.reload();
  await openAccounts(admin);
  await admin.page.locator(`[data-accounts-account="${authorId}"]`).waitFor({ timeout: WAIT_MS });
}, 120_000);

it("a signed-out visitor and a no-role account get the app and no Helm, and every held route refuses them", async () => {
  visitor = await person(`${origin}/`);
  await showsApp(visitor, TITLE_BEFORE);
  await showsApp(plain, TITLE_BEFORE);
  await visitor.tab.untilText("#notes", "no notes", WAIT_MS);
  await plain.tab.untilText("#notes", "no notes", WAIT_MS);
  await expectNoHelm(visitor);
  await expectNoHelm(plain);

  // A live view works with no role: a row someone else wrote reaches both open pages on their stream.
  const note = await fetch(`http://127.0.0.1:${String(port)}/api/note?title=first`, {
    method: "POST",
  });
  expect(note.status).toBe(200);
  await visitor.tab.untilText("#notes", "first", WAIT_MS);
  await plain.tab.untilText("#notes", "first", WAIT_MS);

  const before = await effects(admin);
  const secrets = await call(admin, "POST", "/__karst/secrets/commands", { kind: "status" });
  expect(secrets.status).toBe(200);
  const rows = probes({ basis: secrets.body.digest as string, userId: plainId });
  await expectSignedOutRefused(visitor, rows);
  await expectRoleRefused(
    plain,
    rows.filter(({ requires }) => requires !== "authenticated"),
  );
  // A no-role account lists only their own chats, and has none: the author's chats stay out of it.
  expect((await call(plain, "GET", "/__karst/conversations")).body.sessions).toEqual([]);
  expect(await effects(admin)).toEqual(before);
  expect(await readFile(join(root, ".env"), "utf8").catch(() => "")).not.toContain("GATE_PROBE");

  expect(heldTraffic(visitor)).toEqual([]);
  expect(plainHeldTraffic(plain)).toEqual([]);
}, 120_000);

it("an author has Helm, and a scripted agent turn in their chat edits the app everyone sees", async () => {
  await showsApp(author, TITLE_BEFORE);
  await expectHelm(author, 1);

  await sendPrompt(author.tab, AGENT_PROMPT);
  await untilReply(author.tab, AGENT_REPLY);
  expect(provider.failure).toBeUndefined();
  expect(provider.requests.map((row) => row.step)).toEqual([0, 1]);
  expect(await readFile(join(root, "src/app.tsx"), "utf8")).toContain(TITLE_AFTER);

  await showsApp(author, TITLE_AFTER);
  await showsApp(plain, TITLE_AFTER);
  await showsApp(visitor, TITLE_AFTER);

  // The roles below it saw that happen and still started no Helm of their own.
  await expectNoHelm(visitor);
  await expectNoHelm(plain);
  expect(heldTraffic(visitor)).toEqual([]);
  expect(plainHeldTraffic(plain)).toEqual([]);

  // The same requests that refused a no-role account answer an author, so those refusals were the gate's.
  // What only an admin may do refuses, with no effect.
  const secrets = await call(admin, "POST", "/__karst/secrets/commands", { kind: "status" });
  const rows = probes({ basis: secrets.body.digest as string, userId: authorId });
  for (const row of rows.filter(({ requires }) => requires === "author")) {
    const answer = await call(author, row.method, row.path, row.body);
    expect([row.name, answer.status]).toEqual([row.name, 200]);
  }
  expect(heldTraffic(author)).toContain(EVENTS);
  const before = await effects(admin);
  await expectRoleRefused(
    author,
    rows.filter(({ requires }) => requires === "admin"),
  );
  expect(await effects(admin)).toEqual(before);

  // The panel shows the author the statement, and no Accounts: its read was refused and it hides.
  await openStudio(author.page);
  await author.page.locator('[data-helm-tab="providers"]').click();
  await author.page.locator("[data-auth-statement]").waitFor({ timeout: WAIT_MS });
  await expect
    .poll(() => pageAnswers(author, "/__karst/accounts/commands"), { timeout: WAIT_MS })
    .toEqual([403]);
  expect(await author.page.locator('[data-accounts], [aria-label="Accounts"]').count()).toBe(0);
}, 300_000);

it("an admin changes a secret and roles: a promotion gives the next document Helm, a demotion ends the stream", async () => {
  // A secret, the one role allowed to.
  const status = await call(admin, "POST", "/__karst/secrets/commands", { kind: "status" });
  const secret = await call(admin, "POST", "/__karst/secrets/commands", {
    kind: "set",
    basis: status.body.digest,
    changes: [{ name: "GATE_ADMIN_SECRET", value: "kept" }],
  });
  expect([secret.status, secret.body.outcome]).toEqual([200, "status"]);
  expect(await readFile(join(root, ".env"), "utf8")).toContain("GATE_ADMIN_SECRET");

  // Promotion, through the panel: the same session gets Helm at its next document.
  const cookie = await sessionCookie(plain);
  await setRoleInPanel(admin, plainId, "author");
  const documents = plain.documents.length;
  await plain.page.reload();
  await showsApp(plain, TITLE_AFTER);
  await expectHelm(plain, documents + 1);
  expect(await sessionCookie(plain)).toBe(cookie);
  expect((await call(plain, "GET", "/__karst/settings")).status).toBe(200);
  expect(await openEventStreams(plain)).toHaveLength(1);

  // Demotion: the stream ends, the next request refuses, and the panel's reconnect opens a no-role account's
  // view, which frames only their own chats.
  const open = await openEventStreams(plain);
  const answered = (await eventAnswers(plain)).length;
  await setRoleInPanel(admin, plainId, "no role");
  await expect.poll(() => eventStreamsClosed(plain, open), { timeout: WAIT_MS }).toBe(true);
  const refused = await call(plain, "GET", "/__karst/settings");
  expect(refusal(refused)).toEqual({ status: 403, code: "KST_ROLE_REQUIRED" });
  await expect
    .poll(async () => (await eventAnswers(plain)).slice(answered), { timeout: WAIT_MS })
    .toEqual([200]);
  expect((await openEventStreams(plain)).filter((key) => open.includes(key))).toEqual([]);

  // And their next document is a no-role account's again.
  const after = plain.documents.length;
  await plain.page.reload();
  await showsApp(plain, TITLE_AFTER);
  await lastDocument(plain, after + 1);
  await expectNoHelm(plain);

  // The last admin stays.
  const lastAdmin = await accountsCommand(admin, {
    kind: "set-role",
    userId: adminId,
    role: null,
  });
  expect(lastAdmin.status).toBe(409);
  expect(lastAdmin.body.diagnostics[0].code).toBe("KST_LAST_ADMIN_REMOVAL");
  expect(await roleOf(admin, adminId)).toBe("admin");
  expect(await roleOf(admin, plainId)).toBeNull();
}, 180_000);

it("revoking an author's sessions signs them out on their next request and ends their open stream", async () => {
  const open = await openEventStreams(author);
  expect(open.length).toBeGreaterThan(0);
  const adminStreams = await openEventStreams(admin);
  expect(adminStreams.length).toBeGreaterThan(0);
  const answered = (await eventAnswers(author)).length;

  const revoke = admin.page.waitForResponse(
    (response) => pathOf(response.url()) === "/__karst/accounts/commands",
  );
  await admin.page
    .locator(`[data-accounts-account="${authorId}"] [data-accounts-action="revoke-sessions"]`)
    .click();
  expect((await revoke).status()).toBe(200);

  await expect.poll(() => eventStreamsClosed(author, open), { timeout: WAIT_MS }).toBe(true);
  expect(refusal(await call(author, "GET", "/__karst/settings"))).toEqual(SIGNED_OUT_ANSWER);
  expect(await sessionUser(author)).toBeNull();
  await expect
    .poll(async () => (await eventAnswers(author)).slice(answered), { timeout: WAIT_MS })
    .toContain(401);
  // A reconnect sent before the revoke may still be answering.
  await expect
    .poll(async () => (await openEventStreams(author)).length, { timeout: WAIT_MS })
    .toBe(0);

  // Only that user's stream ended.
  expect(await openEventStreams(admin)).toEqual(adminStreams);

  // Their next document has no Helm, and the app still loads.
  const after = author.documents.length;
  await author.page.reload();
  await showsApp(author, TITLE_AFTER);
  await lastDocument(author, after + 1);
  await expectNoHelm(author);

  // Nothing above restarted the service, wrote an error line, or threw in a page.
  expect(project!.startBlocks()).toBe(1);
  expect(errors).toEqual([]);
  for (const who of [admin, plain, author, visitor]) expect(who.tab.errors).toEqual([]);
}, 120_000);
