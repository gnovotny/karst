// Unified auth authoring T15 in Chrome: a client-rendered app built from the catalog's `SignIn`,
// `UserMenu` and `InviteMember`, a ruled collection and a profile collection as the `people` guidance
// teaches, over a real `karst start --host 0.0.0.0` reached at a non-loopback name. The first admin
// comes through the admin link; the admin invites from inside the app; the invited member creates an
// account with a typed name, gets one profile row and sees only the rows the rule allows, with the
// admin's name and no email; the member signs out from the menu with no reload and back in through
// the in-app form; an author who signs in through that form gets Helm. One start, one Chrome, a fresh
// context per person. The cases run in order on one service, each continuing from the last.
//
// The app's auth source is what filling the three templates writes (`catalog/src/templates/
// sign-in.tsx`, `user-menu.tsx`, `invite-member.tsx`), written here directly. Lower layers own each
// component state (`catalog/test/sign-in-form.test.tsx`, `auth-composites.test.tsx`), the gateway
// answers (`catalog-auth-composites.test.ts`), the stamp's race (`profile-stamp-guidance.test.ts`) and
// the rules' truth table: this proves the assembled path from the browser to the DOM.
import type { BrowserContext, Page, Response } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startAuthProject, type AuthProject } from "./helpers/auth-project-start.js";
import {
  cleanupSurfaces,
  embeddedPanel,
  failFastOn,
  openTab,
  startConversationProvider,
  surfacesFixture,
  type ConversationProvider,
  type PwBrowser,
  type Tab,
} from "../../project-service/test/helpers/program-surfaces.js";

const LAN_NAME = "lan-a.test";
const WAIT_MS = 30_000;

const ADMIN = { email: "admin@example.test", name: "Ada Admin" };
const MEMBER = { email: "bea@example.test", name: "Bea Member" };
const AUTHOR = { email: "cy@example.test", name: "Cy Author" };

const PRIVATE_NOTE = "Private plan";
const SHARED_NOTE = "Shared plan";

const FILES: Readonly<Record<string, string>> = {
  // `profile` is the guidance's profile row; `note` is read by its owner and by the one account it
  // is shared with.
  "src/schema.tsx": `import { collection } from "karst/db";
export const Profile = collection("profile", {
  user: { type: "text", unique: true },
  name: { type: "text", required: true },
}, { access: {
  ownerField: "user",
  read: "authenticated",
  create: "authenticated",
  write: "none",
} });
export const Note = collection("note", {
  title: { type: "text", required: true },
  ownerId: { type: "text" },
  sharedWith: { type: "text" },
}, { access: {
  ownerField: "ownerId",
  read: { any: ["owner", { field: "sharedWith", equals: "$userId" }] },
  create: "authenticated",
  write: "owner",
} });
`,
  "src/people.tsx": `import { create, find, findOne } from "karst/db";
import { currentUser } from "karst/auth";
import { GET } from "@solidjs/web/server-functions";

export async function stampProfile(): Promise<boolean> {
  "use server";
  const me = currentUser();
  if (me === null) return false;
  const mine = await findOne({ collection: "profile", where: { user: { equals: me.id } },
    select: { id: true } });
  if (mine !== null) return true;
  try {
    await create({ collection: "profile", data: { name: me.name || me.email } });
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code !== "KST_UNIQUE_FIELD_CONFLICT") throw error;
  }
  return true;
}

export const listPeople = GET(async () => {
  "use server";
  return find({ collection: "profile", select: { user: true, name: true },
    sort: [{ name: "asc" }], limit: null });
});
`,
  "src/notes.tsx": `import { create, find } from "karst/db";
import { currentUser } from "karst/auth";
import { GET } from "@solidjs/web/server-functions";

export const signedInId = GET(async (): Promise<string | null> => {
  "use server";
  return currentUser()?.id ?? null;
});

export const noteView = GET(async (): Promise<readonly string[]> => {
  "use server";
  const notes = await find({ collection: "note", select: { title: true, ownerId: true },
    sort: [{ title: "asc" }], limit: null });
  const people = await find({ collection: "profile", select: { user: true, name: true }, limit: null });
  const names = new Map(people.map((row) => [row.user, row.name]));
  return notes.map((row) => row.title + " by " + (names.get(row.ownerId) ?? "someone"));
});

export async function addNote(title: string, sharedWith: string): Promise<boolean> {
  "use server";
  await create({ collection: "note", data: { title, sharedWith: sharedWith === "" ? null : sharedWith } });
  return true;
}
`,
  // What filling SignIn (heading filled), UserMenu and InviteMember (no slots filled) writes.
  "src/auth-ui.tsx": `import { createMemo, Loading } from "solid-js";
import { query } from "@solidjs/router";
import { InviteForm, SignInForm, UserMenuView } from "karst/catalog";
import { currentUser } from "karst/auth";

export function SignIn() {
  return <SignInForm heading="Sign in to Team Notes" />;
}

export function UserMenu() {
  const loadUser = query(async () => {
    "use server";
    const user = currentUser();
    return user === null ? null : { id: user.id, name: user.name, email: user.email };
  }, "user-menu-1");
  const user = createMemo(async () => await loadUser());
  return (
    <Loading fallback={null}>
      <UserMenuView user={user()} />
    </Loading>
  );
}

export function InviteMember() {
  const loadUserId = query(async () => {
    "use server";
    return currentUser()?.id ?? null;
  }, "invite-member-1");
  const userId = createMemo(async () => await loadUserId());
  return (
    <Loading fallback={null}>
      <InviteForm userId={userId()} />
    </Loading>
  );
}
`,
  "src/app.tsx": `import { Errored, Loading, Show, createMemo, onSettled } from "solid-js";
import { createRouter, query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { InviteMember, SignIn, UserMenu } from "./auth-ui";
import { listPeople, stampProfile } from "./people";
import { addNote, noteView, signedInId } from "./notes";

const me = query(signedInId, "app-user");
const notes = withLiveRefresh(query(noteView, "note-view"));
const people = withLiveRefresh(query(listPeople, "people"));

function Notes() {
  const rows = createMemo(() => notes());
  const everyone = createMemo(() => people());
  let title: HTMLInputElement | undefined;
  let share: HTMLSelectElement | undefined;
  return <section>
    <p id="notes">{rows().join("; ") || "no notes"}</p>
    <input id="note-title" aria-label="Title" ref={(element) => { title = element; }} />
    <select id="share-with" aria-label="Share with" ref={(element) => { share = element; }}>
      <option value="">Nobody</option>
      {everyone().map((person) => <option value={person.user ?? ""}>{person.name}</option>)}
    </select>
    <button id="add-note" type="button" onClick={() => void addNote(title!.value, share!.value)}>Add note</button>
  </section>;
}

function Home() {
  onSettled(() => {
    void stampProfile();
  });
  const user = createMemo(() => me());
  return <main>
    <header><UserMenu /></header>
    <InviteMember />
    <Loading fallback={<p id="loading">Loading</p>}>
      <Show when={user()} fallback={<div id="sign-in"><SignIn /></div>}>
        <Notes />
      </Show>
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
  // Every profile row, read outside the rules: what the stamp wrote.
  "src/routes/api/profiles.ts": `import { asSystem } from "karst/auth";
import { find } from "karst/db";
export function GET() {
  return asSystem(() => find({ collection: "profile", select: { user: true, name: true },
    sort: [{ name: "asc" }], limit: null }));
}
`,
};

let origin: string;
let browser: PwBrowser;
let provider: ConversationProvider;
let project: AuthProject | undefined;
const contexts: BrowserContext[] = [];

beforeAll(async () => {
  provider = await startConversationProvider([]);
  failFastOn(() => provider.failure);
  // The built catalog, so the app runs the real `SignInForm`, `UserMenuView` and `InviteForm`.
  const fixture = await surfacesFixture(
    FILES,
    {
      routing: { directory: "src/routes", pages: "explicit" },
      execution: { defaultExecutor: "esm" },
      auth: { enabled: true, signup: "invite" },
    },
    { builtCatalog: true },
  );
  project = await startAuthProject({ fixture, provider, lanName: LAN_NAME });
  origin = project.origin;
  browser = project.browser as unknown as PwBrowser;
}, 300_000);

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
  readonly pageErrors: string[];
  /** The body of each document the context received for `/`, in order. */
  readonly documents: string[];
  /** Each answer to `POST /__karst/accounts/commands`, by status. */
  readonly accountsAnswers: number[];
}

const pathOf = (url: string) => new URL(url).pathname;

async function person(url: string): Promise<Person> {
  const context = await (
    browser as unknown as { newContext(): Promise<BrowserContext> }
  ).newContext();
  contexts.push(context);
  const documents: string[] = [];
  const accountsAnswers: number[] = [];
  const pageErrors: string[] = [];
  context.on("response", (response: Response) => {
    const path = pathOf(response.url());
    if (response.request().resourceType() === "document" && path === "/")
      void response.text().then(
        (text) => documents.push(text),
        () => undefined,
      );
    if (path === "/__karst/accounts/commands") accountsAnswers.push(response.status());
  });
  context.on("weberror", (error) => pageErrors.push(error.error().message));
  const opener = { newPage: () => context.newPage() } as unknown as PwBrowser;
  const tab = await openTab(opener, url);
  return {
    context,
    tab,
    page: tab.page as unknown as Page,
    pageErrors,
    documents,
    accountsAnswers,
  };
}

/** Waits for `selector`'s text; on timeout it names what the page showed instead. */
async function shows(who: Person, selector: string, expected: string): Promise<void> {
  const element = who.page.locator(selector).first();
  const deadline = Date.now() + WAIT_MS;
  let seen: string | null = null;
  while (Date.now() < deadline) {
    seen = await element.textContent({ timeout: 1_000 }).catch(() => null);
    if (seen === expected) return;
    await who.page.waitForTimeout(50);
  }
  const main = await who.page
    .locator("main")
    .first()
    .evaluate((element) => element.outerHTML.replace(/ class="[^"]*"/gu, "").slice(0, 2_000))
    .catch(() => "<no main>");
  throw new Error(
    `${selector} on ${who.page.url()} shows ${JSON.stringify(seen)}, not ${JSON.stringify(expected)}; ` +
      `page errors ${JSON.stringify(who.pageErrors)}; main ${main}`,
  );
}

const MENU_LABEL = '[data-user-menu="signed-in"] [data-user-menu-label]';
const showsMenu = (who: Person, label: string) => shows(who, MENU_LABEL, label);

async function documentCount(who: Person, count: number): Promise<string> {
  await expect.poll(() => who.documents.length, { timeout: WAIT_MS }).toBe(count);
  return who.documents.at(-1)!;
}

function bootstrapOf(html: string): { readonly helmWithheld?: unknown } {
  const carrier = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html);
  if (carrier === null) throw new Error(`no bootstrap in ${html.slice(0, 400)}`);
  return JSON.parse(carrier[1]!) as { readonly helmWithheld?: unknown };
}

const sessionUserId = (who: Person) =>
  who.page.evaluate(async () => {
    const response = await fetch("/__karst/auth/get-session");
    const body = (await response.json()) as { readonly user: { readonly id: string } } | null;
    return body?.user.id ?? null;
  });

/** Every profile row, read outside the rules. */
async function profiles(): Promise<readonly { readonly user: string; readonly name: string }[]> {
  const response = await fetch(`http://127.0.0.1:${String(project!.port)}/api/profiles`);
  expect(response.status).toBe(200);
  return (await response.json()) as { user: string; name: string }[];
}

let lastSubmit = 0;
let submitRun = 0;
/**
 * The library's limiter admits 3 on these routes until 10 s pass with none, and every page here has
 * one address.
 */
async function underSignInLimit({ page }: Person): Promise<void> {
  const quiet = lastSubmit + 10_500 - Date.now();
  if (quiet <= 0) submitRun = 0;
  else if (submitRun === 3) {
    await page.waitForTimeout(quiet);
    submitRun = 0;
  }
  submitRun += 1;
  lastSubmit = Date.now();
}

/** Creates an account on the gateway's sign-in page, which then loads `/`. */
async function createAccountOnGateway(
  who: Person,
  account: { readonly email: string; readonly name: string },
): Promise<void> {
  expect(pathOf(who.page.url())).toBe("/__karst/sign-in");
  expect(await who.page.textContent("#password-submit")).toBe("Create account");
  await underSignInLimit(who);
  await who.page.fill('#password-form input[name="email"]', account.email);
  await who.page.fill('#password-form input[name="name"]', account.name);
  await who.page.fill(
    '#password-form input[name="password"]',
    `a long password for ${account.email}`,
  );
  await who.page.click("#password-submit");
  await who.page.waitForURL(`${origin}/`);
}

/** Signs in through the app's own `SignIn`, which finishes by loading the document again. */
async function signInInApp(who: Person, email: string): Promise<void> {
  const form = who.page.locator("#sign-in");
  await form.getByLabel("Email", { exact: true }).waitFor({ timeout: WAIT_MS });
  // An invite-only project offers no account creation without an invite: sign-in is all it shows.
  expect(await form.getByRole("button", { name: "Create account" }).count()).toBe(0);
  await underSignInLimit(who);
  await form.getByLabel("Email", { exact: true }).fill(email);
  await form.getByLabel("Password", { exact: true }).fill(`a long password for ${email}`);
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** An invite made in the app's `InviteMember`: the link it shows once. */
async function inviteInApp(
  admin: Person,
  invite: { readonly email: string; readonly role: "" | "author" },
): Promise<string> {
  const form = admin.page.locator("[data-invite-form]");
  await form.getByLabel("Email (optional)").fill(invite.email);
  // The role is the catalog Select: its trigger opens a listbox of the roles.
  await form.getByLabel("Platform role").click();
  await admin.page
    .getByRole("option", {
      name: invite.role === "" ? "No platform role" : invite.role,
      exact: true,
    })
    .click();
  await form.getByRole("button", { name: "Create invite" }).click();
  const shown = form.locator("[data-invite-link]").getByLabel("Invite link");
  await shown.waitFor({ timeout: WAIT_MS });
  const link = await shown.inputValue();
  await form.getByRole("button", { name: "Done" }).click();
  await shown.waitFor({ state: "detached", timeout: WAIT_MS });
  return link;
}

const mainText = (who: Person) => who.page.locator("main").first().innerText();

let admin: Person;
let member: Person;
let adminId: string;
let memberId: string;
let memberLink: string;
let authorLink: string;

it("the first admin comes through the admin link, and the app shows their name and the invite form", async () => {
  const link = project!.output.find((line) => line.startsWith("admin link: "));
  expect(link).toBeDefined();
  const printed = new URL(link!.slice("admin link: ".length));
  admin = await person(`${origin}${printed.pathname}${printed.search}`);
  await createAccountOnGateway(admin, ADMIN);
  adminId = (await sessionUserId(admin))!;

  await showsMenu(admin, ADMIN.name);
  await admin.page.locator("[data-invite-form]").waitFor({ timeout: WAIT_MS });
  await shows(admin, "#notes", "no notes");
  await expect.poll(profiles, { timeout: WAIT_MS }).toEqual([{ user: adminId, name: ADMIN.name }]);

  // A private note before anyone else exists, so a member who later sees none proves the rule.
  await admin.page.fill("#note-title", PRIVATE_NOTE);
  await admin.page.click("#add-note");
  await shows(admin, "#notes", `${PRIVATE_NOTE} by ${ADMIN.name}`);
}, 240_000);

it("InviteMember creates a member's and an author's invite inside the app", async () => {
  memberLink = await inviteInApp(admin, { email: MEMBER.email, role: "" });
  authorLink = await inviteInApp(admin, { email: AUTHOR.email, role: "author" });
  expect(new URL(memberLink).origin).toBe(origin);
  expect(memberLink).not.toBe(authorLink);
  expect(admin.documents).toHaveLength(1);
}, 60_000);

it("the invited member creates an account with a typed name, gets one profile row and only the rows the rule allows", async () => {
  member = await person(memberLink);
  await createAccountOnGateway(member, MEMBER);
  memberId = (await sessionUserId(member))!;

  await showsMenu(member, MEMBER.name);
  await shows(member, "#notes", "no notes");
  // The status read that would show the form answered no, so the member's page holds none.
  await expect.poll(() => member.accountsAnswers, { timeout: WAIT_MS }).toEqual([403]);
  expect(await member.page.locator("[data-invite-form]").count()).toBe(0);

  // Stamped on load: no app code ran at the sign-up, which happened on the gateway's page.
  await expect
    .poll(async () => (await profiles()).filter((row) => row.user === memberId), {
      timeout: WAIT_MS,
    })
    .toEqual([{ user: memberId, name: MEMBER.name }]);

  // The admin picks the member by the name their profile shows and shares a note with them.
  const option = admin.page.locator("#share-with option", { hasText: MEMBER.name });
  await option.waitFor({ state: "attached", timeout: WAIT_MS });
  expect(await option.getAttribute("value")).toBe(memberId);
  await admin.page.fill("#note-title", SHARED_NOTE);
  await admin.page.selectOption("#share-with", { label: MEMBER.name });
  await admin.page.click("#add-note");
  await shows(admin, "#notes", `${PRIVATE_NOTE} by ${ADMIN.name}; ${SHARED_NOTE} by ${ADMIN.name}`);

  // The shared row reaches the member's open page with the admin's name, and the private one never.
  await shows(member, "#notes", `${SHARED_NOTE} by ${ADMIN.name}`);
  const seen = await mainText(member);
  expect(seen).toContain(ADMIN.name);
  expect(seen).not.toContain("@example.test");
  expect(seen).not.toContain(PRIVATE_NOTE);
  expect(member.documents).toHaveLength(1);
  expect(member.pageErrors).toEqual([]);
}, 120_000);

it("sign-out from UserMenu shows the signed-out app with no reload, and SignIn signs the member back in with a document load", async () => {
  // The account row opens a menu holding Sign out.
  await member.page.locator('[data-user-menu="signed-in"] button').click();
  await member.page.getByRole("menuitem", { name: "Sign out" }).click();
  await member.page.locator('[data-user-menu="signed-out"]').waitFor({ timeout: WAIT_MS });
  await member.page.locator("#sign-in").waitFor({ timeout: WAIT_MS });
  expect(await member.page.locator("#notes").count()).toBe(0);
  expect(await sessionUserId(member)).toBeNull();
  expect(member.documents).toHaveLength(1);

  await signInInApp(member, MEMBER.email);
  const document = await documentCount(member, 2);
  expect(bootstrapOf(document).helmWithheld).toBe(true);
  await showsMenu(member, MEMBER.name);
  await shows(member, "#notes", `${SHARED_NOTE} by ${ADMIN.name}`);
  expect(await sessionUserId(member)).toBe(memberId);

  // The load stamped again and found the row: still one.
  await member.page.waitForTimeout(500);
  expect((await profiles()).filter((row) => row.user === memberId)).toHaveLength(1);
  expect(member.pageErrors).toEqual([]);
}, 120_000);

it("an author who signs in through SignIn gets Helm in the document it loads", async () => {
  const invited = await person(authorLink);
  await createAccountOnGateway(invited, AUTHOR);
  await invited.context.close();

  const author = await person(`${origin}/`);
  expect(bootstrapOf(await documentCount(author, 1)).helmWithheld).toBe(true);
  await signInInApp(author, AUTHOR.email);
  expect(bootstrapOf(await documentCount(author, 2))).not.toHaveProperty("helmWithheld");
  await embeddedPanel(author.tab);
  await showsMenu(author, AUTHOR.name);
  expect(author.pageErrors).toEqual([]);

  expect((await profiles()).map((row) => row.name)).toEqual([ADMIN.name, MEMBER.name, AUTHOR.name]);
  expect(project!.startBlocks()).toBe(1);
  expect(project!.errors).toEqual([]);
}, 240_000);
