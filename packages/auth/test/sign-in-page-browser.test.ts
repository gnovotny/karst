// The page's own script, run for real under jsdom with `fetch` wired to `handle`: what a visitor
// clicks reaches the real routes, and what comes back lands on the page.
import { JSDOM, VirtualConsole, type PageElement, type PageWindow } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openProjectAuth, type ProjectAuth, type ProjectAuthOptions } from "../src/index.js";
import {
  call,
  CookieJar,
  freshClient,
  lastConsoleCode,
  NO_UNVERIFIED,
  PASSWORD,
  seedAdmin,
  seedAdminByCode,
  storeRows,
  temporaryDirectory,
  unverifiedIdentities,
} from "./support.js";

const ORIGIN = "http://127.0.0.1:4173";
const PAGE = `${ORIGIN}/__karst/sign-in`;
/** Where the page goes after signing in: a fragment of its own URL, which jsdom really navigates. */
const ARRIVED = `${new URLSearchParams({ return: "/__karst/sign-in#arrived" }).toString()}`;

let root: ReturnType<typeof temporaryDirectory>;
let opened: ProjectAuth[];
let windows: PageWindow[];
const stateDirectory = () => `${root.path}/auth`;

beforeEach(() => {
  root = temporaryDirectory();
  opened = [];
  windows = [];
});
afterEach(() => {
  for (const window of windows) window.close();
  for (const auth of opened) auth.close();
  root.remove();
});

async function open(overrides: Partial<ProjectAuthOptions> = {}) {
  const lines: string[] = [];
  const auth = await openProjectAuth({
    stateDirectory: stateDirectory(),
    signup: "open",
    writeTerminal: (line) => lines.push(line),
    ...overrides,
  });
  opened.push(auth);
  return { auth, lines, readCode: () => lastConsoleCode(lines) };
}

/** What a browser would send, from this page: its cookies, and the `Origin` of a same-origin POST. */
function wiredFetch(auth: ProjectAuth, jar: CookieJar, seen: { path: string; body: unknown }[]) {
  return async (input: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("host", new URL(ORIGIN).host);
    if (jar.header !== "") headers.set("cookie", jar.header);
    if (init.method === "POST") headers.set("origin", ORIGIN);
    seen.push({
      path: input,
      body: typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
    });
    const response = await auth.handle(
      new Request(new URL(input, ORIGIN), { ...init, headers }),
      freshClient(),
    );
    jar.take(response);
    return response;
  };
}

/** One visit: the page as `handle` answers it, parsed and its script run. A script error fails it. */
async function visit(auth: ProjectAuth, jar: CookieJar, query = ARRIVED) {
  const response = await auth.handle(
    new Request(`${PAGE}?${query}`, {
      headers: { host: new URL(ORIGIN).host, ...(jar.header === "" ? {} : { cookie: jar.header }) },
    }),
    freshClient(),
  );
  const errors: Error[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => errors.push(error));
  const seen: { path: string; body: unknown }[] = [];
  const { window } = new JSDOM(await response.text(), {
    url: PAGE,
    runScripts: "dangerously",
    virtualConsole,
    beforeParse(page) {
      page.fetch = wiredFetch(auth, jar, seen);
    },
  });
  windows.push(window);
  const element = (id: string): PageElement => {
    const found = window.document.getElementById(id);
    if (found === null) throw new Error(`no #${id}`);
    return found;
  };
  const fill = (form: string, values: Readonly<Record<string, string>>) => {
    for (const [name, value] of Object.entries(values)) {
      element(form).elements[name]!.value = value;
    }
    element(form).requestSubmit();
  };
  const notice = () => element("notice").textContent ?? "";
  const arrived = () =>
    vi.waitFor(() => {
      expect(notice()).toBe("");
      expect(window.location.hash).toBe("#arrived");
    });
  const said = (text: string) => vi.waitFor(() => expect(notice()).toContain(text));
  /** Waits out `run`: the page disables its buttons for the length of a request. */
  const settled = () =>
    vi.waitFor(() => {
      expect(window.document.querySelector("button:disabled")).toBeNull();
    });
  return { window, element, fill, notice, arrived, said, settled, errors, seen };
}

const signedInAs = async (auth: ProjectAuth, jar: CookieJar) => {
  const response = await call(auth, "/get-session", { cookie: jar.header });
  const body = (await response.json()) as { user: { email: string } } | null;
  return body?.user.email ?? null;
};

const signOut = async (auth: ProjectAuth, jar: CookieJar) => {
  jar.take(await call(auth, "/sign-out", { body: {}, cookie: jar.header }));
};

async function adminLinkJar(auth: ProjectAuth): Promise<CookieJar> {
  const link = (await auth.issueAdminLink())!;
  const jar = new CookieJar();
  jar.take(
    await auth.handle(
      new Request(`${ORIGIN}${link}`, { headers: { host: new URL(ORIGIN).host } }),
      freshClient(),
    ),
  );
  return jar;
}

describe("with mail off", () => {
  it("creates the admin from the link, then signs back in with the password", async () => {
    const { auth } = await open();
    const jar = await adminLinkJar(auth);

    const signUp = await visit(auth, jar);
    expect(signUp.element("password-submit").textContent).toBe("Create account");
    expect(signUp.element("sign-up-name").hidden).toBe(false);
    // The Name input left blank: an empty name, not the email.
    signUp.fill("password-form", { email: "admin@example.test", password: PASSWORD });
    await signUp.arrived();
    expect(await signedInAs(auth, jar)).toBe("admin@example.test");
    expect(signUp.seen.find(({ path }) => path.endsWith("/sign-up/email"))?.body).toEqual({
      email: "admin@example.test",
      password: PASSWORD,
      name: "",
    });
    expect(storeRows(stateDirectory(), `SELECT name FROM "user"`)).toEqual([{ name: "" }]);
    expect(signUp.errors).toEqual([]);

    await signOut(auth, jar);
    const signIn = await visit(auth, jar);
    expect(signIn.element("password-submit").textContent).toBe("Sign in");
    expect(signIn.element("sign-up-name").hidden).toBe(true);
    signIn.fill("password-form", { email: "admin@example.test", password: PASSWORD });
    await signIn.arrived();
    expect(await signedInAs(auth, jar)).toBe("admin@example.test");
    expect(signIn.errors).toEqual([]);
  });

  it("switches between sign-in and Create account in open mode", async () => {
    const { auth } = await open();
    await seedAdmin(auth);
    const jar = new CookieJar();
    const page = await visit(auth, jar);
    expect(page.element("password-submit").textContent).toBe("Sign in");
    expect(page.element("sign-up-name").hidden).toBe(true);
    page.window.document.querySelector('[data-mode="sign-up"]')!.click();
    expect(page.element("password-submit").textContent).toBe("Create account");
    expect(page.element("sign-up-name").hidden).toBe(false);
    expect(
      page.window.document.querySelector('[data-mode="sign-up"]')!.getAttribute("aria-pressed"),
    ).toBe("true");
    page.fill("password-form", {
      email: "new@example.test",
      name: "  New Person ",
      password: PASSWORD,
    });
    await page.arrived();
    expect(await signedInAs(auth, jar)).toBe("new@example.test");
    expect(
      storeRows(stateDirectory(), `SELECT name FROM "user" WHERE email = 'new@example.test'`),
    ).toEqual([{ name: "New Person" }]);
  });

  it("shows a refused sign-in, with its message, and stays on the page", async () => {
    const { auth } = await open();
    await seedAdmin(auth);
    const jar = new CookieJar();
    const page = await visit(auth, jar);
    page.fill("password-form", { email: "admin@example.test", password: "wrong password here" });
    await page.said("Invalid email or password");
    expect(page.window.location.hash).toBe("");
    await page.settled();
    expect(await signedInAs(auth, jar)).toBeNull();
    expect(page.errors).toEqual([]);
  });

  it("shows a coded refusal the same way", async () => {
    const { auth } = await open({ signup: "open" });
    await seedAdmin(auth);
    const jar = new CookieJar();
    const page = await visit(auth, jar);
    // A page that offered Create account, in a project flipped to invite-only since it loaded.
    const invite = await open({ signup: "invite", stateDirectory: `${stateDirectory()}-flipped` });
    await seedAdmin(invite.auth);
    page.window.fetch = wiredFetch(invite.auth, jar, []);
    page.window.document.querySelector('[data-mode="sign-up"]')!.click();
    page.fill("password-form", { email: "late@example.test", password: PASSWORD });
    await page.said("(KST_SIGN_UP_REFUSED)");
    expect(await signedInAs(auth, jar)).toBeNull();
  });

  it("shows a server-rendered error before the script runs, and the script keeps it", async () => {
    const { auth } = await open();
    await seedAdmin(auth);
    const page = await visit(auth, new CookieJar(), "error=KST_OIDC_EMAIL_UNVERIFIED");
    expect(page.notice()).toContain("(KST_OIDC_EMAIL_UNVERIFIED)");
    expect(page.element("notice").hidden).toBe(false);
    expect(page.errors).toEqual([]);
  });
});

describe("with mail on", () => {
  it("creates the admin with a code, offers a password, and that password signs in", async () => {
    const { auth, readCode } = await open({ mail: "console" });
    const jar = await adminLinkJar(auth);

    const page = await visit(auth, jar);
    expect(page.element("code-enter").hidden).toBe(true);
    page.fill("code-send", { email: "admin@example.test", name: "Ada Admin" });
    await vi.waitFor(() => expect(page.element("code-enter").hidden).toBe(false));
    expect(page.element("choose").hidden).toBe(true);
    expect(page.element("code-hint").textContent).toContain("admin@example.test");
    expect(page.seen.at(-1)?.body).toEqual({ email: "admin@example.test", type: "sign-in" });
    await page.settled();

    page.fill("code-enter", { code: readCode() });
    await vi.waitFor(() => expect(page.element("set-password").hidden).toBe(false));
    expect(page.element("code-enter").hidden).toBe(true);
    expect(await signedInAs(auth, jar)).toBe("admin@example.test");
    expect(unverifiedIdentities(stateDirectory())).toEqual(NO_UNVERIFIED);
    expect(page.seen.find(({ path }) => path.endsWith("/sign-in/email-otp"))?.body).toMatchObject({
      email: "admin@example.test",
      name: "Ada Admin",
    });
    expect(storeRows(stateDirectory(), `SELECT name FROM "user"`)).toEqual([{ name: "Ada Admin" }]);
    await page.settled();

    page.fill("set-password", { password: PASSWORD });
    await page.arrived();
    expect(page.errors).toEqual([]);

    await signOut(auth, jar);
    expect(await signedInAs(auth, jar)).toBeNull();
    const again = await visit(auth, jar);
    again.fill("password-form", { email: "admin@example.test", password: PASSWORD });
    await again.arrived();
    expect(await signedInAs(auth, jar)).toBe("admin@example.test");
    expect(unverifiedIdentities(stateDirectory())).toEqual(NO_UNVERIFIED);
  });

  it("lets a visitor skip the password, and a later code sign-in offers it again", async () => {
    const { auth, readCode } = await open({ mail: "console" });
    await seedAdminByCode(auth, readCode);
    const jar = new CookieJar();
    const email = "skips@example.test";

    const page = await visit(auth, jar);
    page.fill("code-send", { email });
    await vi.waitFor(() => expect(page.element("code-enter").hidden).toBe(false));
    await page.settled();
    page.fill("code-enter", { code: readCode() });
    await vi.waitFor(() => expect(page.element("set-password").hidden).toBe(false));
    await page.settled();
    page.element("set-password-skip").click();
    await page.arrived();
    expect(
      storeRows(stateDirectory(), `SELECT 1 FROM account WHERE providerId = 'credential'`),
    ).toEqual([]);

    await signOut(auth, jar);
    const again = await visit(auth, jar);
    again.fill("code-send", { email });
    await vi.waitFor(() => expect(again.element("code-enter").hidden).toBe(false));
    await again.settled();
    again.fill("code-enter", { code: readCode() });
    await vi.waitFor(() => expect(again.element("set-password").hidden).toBe(false));
  });

  it("does not offer a password to an account that has one", async () => {
    const { auth, readCode } = await open({ mail: "console" });
    await seedAdminByCode(auth, readCode);
    const jar = new CookieJar();
    const email = "has-one@example.test";

    const first = await visit(auth, jar);
    first.fill("code-send", { email });
    await vi.waitFor(() => expect(first.element("code-enter").hidden).toBe(false));
    await first.settled();
    first.fill("code-enter", { code: readCode() });
    await vi.waitFor(() => expect(first.element("set-password").hidden).toBe(false));
    await first.settled();
    first.fill("set-password", { password: PASSWORD });
    await first.arrived();
    await signOut(auth, jar);

    const second = await visit(auth, jar);
    second.fill("code-send", { email });
    await vi.waitFor(() => expect(second.element("code-enter").hidden).toBe(false));
    await second.settled();
    second.fill("code-enter", { code: readCode() });
    await second.arrived();
    expect(second.element("set-password").hidden).toBe(true);
  });

  it("shows a wrong code, stays on the code form, and a resend gives one that works", async () => {
    const { auth, readCode, lines } = await open({ mail: "console" });
    await seedAdminByCode(auth, readCode);
    const jar = new CookieJar();

    const page = await visit(auth, jar);
    page.fill("code-send", { email: "wrong@example.test" });
    await vi.waitFor(() => expect(page.element("code-enter").hidden).toBe(false));
    await page.settled();
    page.fill("code-enter", { code: "000000" });
    await page.said("Invalid OTP");
    expect(page.element("code-enter").hidden).toBe(false);
    await page.settled();

    const before = lines.length;
    page.element("code-resend").click();
    await page.said("a new code is on its way");
    expect(lines.length).toBe(before + 1);
    await page.settled();

    page.element("code-back").click();
    expect(page.element("choose").hidden).toBe(false);
    expect(page.element("code-enter").hidden).toBe(true);
    expect(page.notice()).toBe("");
  });

  it("says the same thing for an address that gets no code", async () => {
    const { auth, readCode, lines } = await open({ mail: "console", signup: "invite" });
    await seedAdminByCode(auth, readCode);
    const before = lines.length;
    const page = await visit(auth, new CookieJar());
    page.fill("code-send", { email: "stranger@example.test" });
    await vi.waitFor(() => expect(page.element("code-enter").hidden).toBe(false));
    expect(page.element("code-hint").textContent).toBe(
      "If stranger@example.test can sign in here, a code is on its way to it.",
    );
    expect(lines.length).toBe(before);
  });
});

describe("OIDC buttons", () => {
  const IDP = { id: "idp", discoveryUrl: "http://127.0.0.1:9/", clientId: "c", clientSecret: "s" };

  it("asks the route for the validated return path, and goes where it answers", async () => {
    const { auth } = await open({ oidc: [IDP] });
    await seedAdmin(auth);
    const page = await visit(auth, new CookieJar(), ARRIVED);
    const seen: unknown[] = [];
    page.window.fetch = async (_input, init) => {
      seen.push(JSON.parse(init?.body as string));
      return Response.json({ url: `${PAGE}#arrived` });
    };
    page.window.document.querySelector('[data-provider="idp"]')!.click();
    await page.arrived();
    expect(seen).toEqual([{ provider: "idp", callbackURL: "/__karst/sign-in#arrived" }]);
  });

  it("does not go to an address that is not http(s)", async () => {
    const { auth } = await open({ oidc: [IDP] });
    await seedAdmin(auth);
    const page = await visit(auth, new CookieJar());
    page.window.fetch = async () => Response.json({ url: "javascript:alert(1)" });
    page.window.document.querySelector('[data-provider="idp"]')!.click();
    await page.said("without an address to continue to");
    expect(page.errors).toEqual([]);
  });
});
