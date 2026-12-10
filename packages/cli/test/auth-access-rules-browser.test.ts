// Access rules in Chrome: one unchanged query on one SSR app gives a signed-out visitor, two
// non-authors and an accountant different rows, over a real `karst start --host 0.0.0.0` reached at a
// non-loopback name. Count, labels and picker agree with the rows; a write's refusal reaches the route;
// a membership or role change reaches an open page with no reload. One start, one Chrome, a fresh
// context per user. The cases run in order on one service, each continuing from the last.
//
// Lower layers own the compile's truth table and each write's checks (`collection-access`,
// `access-rule-writes`), and the panel's reducers: this proves the assembled path from sign-in to DOM.
import type { Browser, BrowserContext, Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startAuthProject, type AuthProject } from "./helpers/auth-project-start.js";
import {
  cleanupSurfaces,
  failFastOn,
  startConversationProvider,
  surfacesFixture,
  type ConversationProvider,
} from "../../project-service/test/helpers/program-surfaces.js";

const LAN_NAME = "lan-a.test";
const WAIT_MS = 30_000;

const ALPHA = "Team Alpha";
const BETA = "Team Beta";
const NO_LABEL = "no label";

// `membership` holds its own rule so that an `asSystem` route or an accountant must write it, and so
// that a member's path rule reading it proves a rule path reads the raw join. `team` holds a rule of
// its own so that the picker and the labels have a hidden target to leave out.
const FILES: Readonly<Record<string, string>> = {
  "src/schema.tsx": `import { collection } from "karst/db";
export const Team = collection("team", {
  name: { type: "text", required: true },
  members: { type: "join", collection: "membership", on: "team" },
}, {
  title: "name",
  access: { read: { any: [{ role: "accountant" }, { path: "members.user", contains: "$userId" }] }, write: "none" },
});
export const Membership = collection("membership", {
  team: { type: "relationship", collection: "team", required: true },
  user: { type: "text", required: true },
}, { access: { read: { role: "accountant" }, write: { role: "accountant" } } });
export const Invoice = collection("invoice", {
  number: { type: "text", required: true },
  ownerId: { type: "text" },
  team: { type: "relationship", collection: "team" },
  forwardedTo: { type: "relationship", collection: "team" },
  status: { type: "enum", values: ["draft", "paid"], default: "draft" },
  memo: { type: "text" },
}, {
  access: {
    ownerField: "ownerId",
    read: { any: [{ role: "accountant" }, { path: "team.members.user", contains: "$userId" }] },
    create: "authenticated",
    write: "owner",
    fields: { status: { write: { role: "accountant" } } },
  },
});
`,
  "src/operations.tsx": `import { count, find, relationshipOptions } from "karst/db";
import { GET } from "@solidjs/web/server-functions";

export const invoiceView = GET(async () => {
  "use server";
  const rows = await find({
    collection: "invoice",
    select: { number: true, teamId: true, forwardedToId: true },
    labels: true,
    sort: [{ number: "asc" }],
    limit: null,
  });
  return {
    rows: rows.map((row) => row.number + ":" + (row._labels.teamId?.label ?? "${NO_LABEL}")),
    forwarded: rows
      .filter((row) => row.forwardedToId !== null)
      .map((row) => row.number + ">" + row.forwardedToId + ":" + (row._labels.forwardedToId?.label ?? "${NO_LABEL}")),
    count: await count({ collection: "invoice" }),
    picker: await relationshipOptions({ collection: "invoice", field: "teamId" }),
  };
});
`,
  "src/app.tsx": `import { Errored, Loading, createMemo } from "solid-js";
import { createRouter, query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { invoiceView } from "./operations";

const invoices = withLiveRefresh(query(invoiceView, "invoice-view"));

function Home() {
  const view = createMemo(() => invoices());
  return <main>
    <Loading fallback={<p id="loading">Loading</p>}>
      <section>
        <p id="rows">{view().rows.join(",") || "no invoices"}</p>
        <p id="count">{view().count}</p>
        <p id="forwarded">{view().forwarded.join(",")}</p>
        <select id="picker">{view().picker.map((team) => <option value={team.value}>{team.label}</option>)}</select>
      </section>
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
  "src/routes/api/seed.ts": `import { asSystem } from "karst/auth";
import { create, find } from "karst/db";
export async function POST(event: { request: Request }) {
  const { ada, bob } = (await event.request.json()) as { ada: string; bob: string };
  return asSystem(async () => {
    const alpha = await create({ collection: "team", data: { name: "${ALPHA}" }, select: { id: true } });
    const beta = await create({ collection: "team", data: { name: "${BETA}" }, select: { id: true } });
    await create({ collection: "membership", data: { teamId: alpha.id, user: ada }, select: { id: true } });
    await create({ collection: "membership", data: { teamId: beta.id, user: bob }, select: { id: true } });
    const adaOwn = await create({ collection: "invoice", data: { number: "INV-A1", ownerId: ada, teamId: alpha.id }, select: { id: true } });
    await create({ collection: "invoice", data: { number: "INV-A2", teamId: alpha.id, forwardedToId: beta.id }, select: { id: true } });
    const bobOwn = await create({ collection: "invoice", data: { number: "INV-B1", ownerId: bob, teamId: beta.id }, select: { id: true } });
    return { alpha: alpha.id, beta: beta.id, adaOwn: adaOwn.id, bobOwn: bobOwn.id };
  });
}
export function GET() {
  return asSystem(() => find({ collection: "invoice", select: { number: true, status: true, memo: true }, sort: [{ number: "asc" }], limit: null }));
}
`,
  "src/routes/api/invoice.ts": `import { update } from "karst/db";
async function refusal(write: () => Promise<unknown>) {
  try {
    await write();
    return { code: null };
  } catch (error) {
    return { code: (error as { code?: string }).code };
  }
}
async function idOf(event: { request: Request }) {
  return ((await event.request.json()) as { id: string }).id;
}
export async function POST(event: { request: Request }) {
  const id = await idOf(event);
  return refusal(() => update({ collection: "invoice", id, data: { memo: "amended" }, select: { id: true } }));
}
export async function PUT(event: { request: Request }) {
  const id = await idOf(event);
  return refusal(() => update({ collection: "invoice", id, data: { status: "paid" }, select: { id: true } }));
}
`,
  "src/routes/api/membership.ts": `import { asSystem } from "karst/auth";
import { create, removeMany } from "karst/db";
async function pairOf(event: { request: Request }) {
  return (await event.request.json()) as { team: string; user: string };
}
export async function POST(event: { request: Request }) {
  const { team, user } = await pairOf(event);
  await asSystem(() => create({ collection: "membership", data: { teamId: team, user }, select: { id: true } }));
  return { added: true };
}
export async function DELETE(event: { request: Request }) {
  const { team, user } = await pairOf(event);
  return removeMany({ collection: "membership", where: { teamId: { equals: team }, user: { equals: user } } });
}
`,
};

let origin: string;
let browser: Browser;
let provider: ConversationProvider;
let project: AuthProject | undefined;
const contexts: BrowserContext[] = [];

/** One context and page, with what it requested and what went wrong in it. */
interface Visitor {
  readonly page: Page;
  readonly pageErrors: string[];
  readonly refused: string[];
  /** Every request this page sent, as `METHOD /path`. */
  readonly requests: string[];
  /** Each load of the app's page, so a reload shows. */
  readonly documents: string[];
}

async function visitor(): Promise<Visitor> {
  const context = await browser.newContext();
  contexts.push(context);
  const page = await context.newPage();
  const pageErrors: string[] = [];
  const refused: string[] = [];
  const requests: string[] = [];
  const documents: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400) refused.push(`${String(response.status())} ${response.url()}`);
  });
  page.on("request", (request) => {
    requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
    if (request.resourceType() === "document" && request.url() === `${origin}/`)
      documents.push(request.url());
  });
  return { page, pageErrors, refused, requests, documents };
}

const queryReads = ({ requests }: Visitor) =>
  requests.filter((row) => row.startsWith("GET /_server/")).length;

interface View {
  readonly rows: string;
  readonly count: string;
  readonly forwarded: string;
  readonly picker: readonly string[];
}

const NOTHING: View = { rows: "no invoices", count: "0", forwarded: "", picker: [] };

function readView({ page }: Visitor): Promise<View | null> {
  return page
    .evaluate(() => {
      const text = (id: string) => document.getElementById(id)?.textContent ?? null;
      const rows = text("rows");
      return rows === null
        ? null
        : {
            rows,
            count: text("count") ?? "",
            forwarded: text("forwarded") ?? "",
            picker: [...document.querySelectorAll("#picker option")].map(
              (option) => option.textContent ?? "",
            ),
          };
    })
    .catch(() => null);
}

/** Waits for the whole view; on timeout it names what the page showed instead. */
async function shows(who: Visitor, expected: View): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  let seen: View | null = null;
  while (Date.now() < deadline) {
    seen = await readView(who);
    if (seen !== null && JSON.stringify(seen) === JSON.stringify(expected)) return;
    await who.page.waitForTimeout(50);
  }
  const fault = await who.page
    .locator("#app-error, [data-project-diagnostic]")
    .allTextContents()
    .catch(() => []);
  throw new Error(
    `${who.page.url()} shows ${JSON.stringify(seen)}, not ${JSON.stringify(expected)}; ` +
      `faults ${JSON.stringify(fault)}; page errors ${JSON.stringify(who.pageErrors)}; ` +
      `refused ${JSON.stringify(who.refused)}`,
  );
}

/** The page is the one first loaded, with no fault in it. */
async function expectUnbroken(who: Visitor): Promise<void> {
  expect(who.documents).toHaveLength(1);
  expect(await who.page.locator("#app-error, [data-project-diagnostic]").count()).toBe(0);
  expect(who.pageErrors).toEqual([]);
  expect(who.refused).toEqual([]);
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

/** Submits the sign-in page, which navigates to `/`; answers the session's user. */
async function submitPassword(who: Visitor, email: string) {
  await underSignInLimit(who);
  const landed = who.page.waitForResponse((response) => response.url() === `${origin}/`);
  await who.page.fill('#password-form input[name="email"]', email);
  await who.page.fill('#password-form input[name="password"]', `a long password for ${email}`);
  await who.page.click("#password-submit");
  await (await landed).text();
  const session = await who.page.evaluate(async () => {
    const response = await fetch("/__karst/auth/get-session");
    return (await response.json()) as { readonly user: { readonly id: string } };
  });
  return session.user.id;
}

/** A fresh context signed up through the gateway's page, which is open sign-up here. */
async function signUp(email: string) {
  const who = await visitor();
  await who.page.goto(`${origin}/__karst/sign-in`);
  await who.page.click('[data-mode="sign-up"]');
  return { who, id: await submitPassword(who, email) };
}

/** A same-origin request from inside the page, so the browser attaches its cookie and `Origin`. */
function call(who: Visitor, method: string, path: string, body: unknown): Promise<any> {
  return who.page.evaluate(
    async ([verb, at, payload]) => {
      const response = await fetch(at as string, {
        method: verb as string,
        headers: {
          "content-type": "application/json",
          "x-karst-project-client":
            document.documentElement.getAttribute("data-project-client") ?? "",
        },
        body: JSON.stringify(payload),
      });
      return response.json() as unknown;
    },
    [method, path, body] as const,
  );
}

/** A request from no browser, a webhook's shape, runs as nobody. Only Chrome resolves the LAN name. */
async function webhook(path: string, data: unknown): Promise<any> {
  const response = await fetch(`http://127.0.0.1:${String(project!.port)}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
  expect(response.status).toBe(200);
  return response.json();
}

async function setAppRoles(userId: string, roles: readonly string[]): Promise<void> {
  const answer = await call(admin, "POST", "/__karst/accounts/commands", {
    kind: "set-app-roles",
    userId,
    roles,
  });
  expect(answer.outcome).toBe("status");
}

/** Every invoice's writable state, read outside the rules. */
async function storedInvoices() {
  const response = await fetch(`http://127.0.0.1:${String(project!.port)}/api/seed`);
  expect(response.status).toBe(200);
  return (await response.json()) as readonly {
    readonly number: string;
    readonly status: string;
    readonly memo: string | null;
  }[];
}

let anonymous: Visitor;
let admin: Visitor;
let ada: Visitor;
let bob: Visitor;
let carol: Visitor;
let adaId: string;
let bobId: string;
let carolId: string;
let seeded: {
  readonly alpha: string;
  readonly beta: string;
  readonly adaOwn: string;
  readonly bobOwn: string;
};

beforeAll(async () => {
  provider = await startConversationProvider([]);
  failFastOn(() => provider.failure);
  const fixture = await surfacesFixture(FILES, {
    routing: { directory: "src/routes", pages: "explicit" },
    delivery: { ssr: true },
    execution: { defaultExecutor: "esm" },
    auth: { enabled: true, signup: "open", roles: ["accountant"] },
  });
  project = await startAuthProject({ fixture, provider, lanName: LAN_NAME });
  ({ origin, browser } = project);

  // The rows exist before the signed-out visitor looks, so that seeing none means the rule held.
  const link = project.output.find((line) => line.startsWith("admin link: "));
  expect(link).toBeDefined();
  const printed = new URL(link!.slice("admin link: ".length));
  admin = await visitor();
  await admin.page.goto(`${origin}${printed.pathname}${printed.search}`);
  await submitPassword(admin, "admin@example.test");
  ({ who: ada, id: adaId } = await signUp("ada@example.test"));
  ({ who: bob, id: bobId } = await signUp("bob@example.test"));
  ({ who: carol, id: carolId } = await signUp("carol@example.test"));
  anonymous = await visitor();
  seeded = await webhook("/api/seed", { ada: adaId, bob: bobId });
}, 300_000);

afterAll(async () => {
  await Promise.all(contexts.map((context) => context.close()));
  await project?.stop();
  await provider?.close();
  await cleanupSurfaces();
  failFastOn(undefined);
}, 120_000);

// Ada, Bob and Carol's pages opened before the seed, so each continues on its live query from here.
const ADA_VIEW = (): View => ({
  rows: `INV-A1:${ALPHA},INV-A2:${ALPHA}`,
  count: "2",
  forwarded: `INV-A2>${seeded.beta}:${NO_LABEL}`,
  picker: [ALPHA],
});
const BOB_VIEW: View = { rows: `INV-B1:${BETA}`, count: "1", forwarded: "", picker: [BETA] };
const ALL_VIEW = (): View => ({
  rows: `INV-A1:${ALPHA},INV-A2:${ALPHA},INV-B1:${BETA}`,
  count: "3",
  forwarded: `INV-A2>${seeded.beta}:${BETA}`,
  picker: [ALPHA, BETA],
});

it("a signed-out visitor's page renders with no rows and no error", async () => {
  const opened = await anonymous.page.goto(`${origin}/`);
  expect(opened!.status()).toBe(200);
  const html = await opened!.text();
  expect(html).not.toContain("INV-");
  expect(html).not.toContain(ALPHA);
  await shows(anonymous, NOTHING);
  await expectUnbroken(anonymous);
}, 60_000);

it("ada sees only her team's invoices; count, labels and picker agree; a hidden label is absent and its id kept", async () => {
  await shows(ada, ADA_VIEW());
  await expectUnbroken(ada);
  // The server's render holds her rows and no one else's.
  const rendered = await ada.page.evaluate(async () => (await fetch("/")).text());
  expect(rendered).toContain("INV-A1");
  expect(rendered).not.toContain("INV-B1");
  expect(rendered).not.toContain(BETA);
}, 60_000);

it("bob, through the same query, sees only his team's", async () => {
  await shows(bob, BOB_VIEW);
  await expectUnbroken(bob);
}, 60_000);

it("an accountant sees all, once the role reaches their open page", async () => {
  await shows(carol, NOTHING);
  await setAppRoles(carolId, ["accountant"]);
  await shows(carol, ALL_VIEW());
  await expectUnbroken(carol);
}, 60_000);

it("ada's write to bob's invoice is an absent row, and her status write is refused; nothing is written", async () => {
  const before = await storedInvoices();
  expect((await call(ada, "POST", "/api/invoice", { id: seeded.bobOwn })).code).toBe(
    "KST_WRITE_TARGET_STALE",
  );
  expect((await call(ada, "PUT", "/api/invoice", { id: seeded.adaOwn })).code).toBe(
    "KST_FIELD_ACCESS_DENIED",
  );
  expect(await storedInvoices()).toEqual(before);

  // Her own row takes a key the rules leave open, so the refusals above are the rules' and no more.
  expect((await call(ada, "POST", "/api/invoice", { id: seeded.adaOwn })).code).toBeNull();
  expect((await storedInvoices()).find((row) => row.number === "INV-A1")?.memo).toBe("amended");
}, 60_000);

it("adding ada to bob's team updates her open query, with no reload", async () => {
  await webhook("/api/membership", { team: seeded.beta, user: adaId });
  await shows(ada, ALL_VIEW());
  await expectUnbroken(ada);
}, 60_000);

it("bob's open page follows a membership and a role, and another's role change leaves it alone", async () => {
  const removed = await call(carol, "DELETE", "/api/membership", {
    team: seeded.beta,
    user: bobId,
  });
  expect(removed.count).toBe(1);
  await shows(bob, NOTHING);

  // No table changes here, so only his binding closing can bring the refetch, under the new role.
  const beforeGrant = queryReads(bob);
  await setAppRoles(bobId, ["accountant"]);
  await shows(bob, ALL_VIEW());
  expect(queryReads(bob)).toBeGreaterThan(beforeGrant);

  // Carol's role leaves and her page empties, so the close went out; bob read nothing from it.
  const reads = queryReads(bob);
  await setAppRoles(carolId, []);
  await shows(carol, NOTHING);
  expect(queryReads(bob)).toBe(reads);
  await shows(bob, ALL_VIEW());

  // His role leaves: the refetch reads as a user with no team, and the rows go.
  await setAppRoles(bobId, []);
  await shows(bob, NOTHING);
  await expectUnbroken(bob);
  await expectUnbroken(carol);

  // Nothing above restarted the service or wrote an error line.
  expect(project!.startBlocks()).toBe(1);
  expect(project!.errors).toEqual([]);
  for (const who of [anonymous, ada]) expect(who.pageErrors).toEqual([]);
}, 120_000);
