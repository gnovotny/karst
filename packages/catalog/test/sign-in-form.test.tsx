// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://127.0.0.1:4173/"}
/**
 * `SignInForm` against a real gateway: `fetch` is wired to `@karst/auth`'s `handle` over a real
 * account store, so each state comes from `GET /__karst/auth/sign-in-view` and each action reaches
 * the real routes. A sign-in finishes by loading a document; `location` records each load a browser
 * would make, and lets jsdom make a fragment navigation, which loads none. The document has the
 * gateway's origin, as an application's does; the library, loaded under jsdom, reads it as its own.
 * The shared table test keeping the catalog's copies equal to `@karst/auth`'s is
 * `project-service/test/catalog-auth-composites.test.ts`.
 */
import type { JSX } from "@solidjs/web";
import { Show, createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  openProjectAuth,
  type ProjectAuth,
  type ProjectAuthOptions,
} from "../../auth/src/index.js";
import {
  call,
  CookieJar,
  freshClient,
  lastConsoleCode,
  PASSWORD,
  seedAdmin,
  seedAdminByCode,
  storeRows,
  temporaryDirectory,
} from "../../auth/test/support.js";
import { SignInForm } from "../src/solid/index";
import {
  AUTH_BASE_PATH,
  SIGN_IN_MESSAGES,
  STORE_UNAVAILABLE_MESSAGE,
} from "../src/solid/composite/gateway-auth";
import { installCatalogDomShims, mount, tick } from "./solid-harness";

const ORIGIN = "http://127.0.0.1:4173";
/** Another document than the page the tests run on. */
const ARRIVED = "/arrived";

const realLocation = globalThis.location;
const withoutFragment = (url: URL) => url.href.slice(0, url.href.length - url.hash.length);
/** Each document a browser would load for the page's `location` calls, as its address. */
let loads: string[];

/**
 * `location` as a browser's: `assign` loads a document unless it only changes the fragment of this
 * one, which jsdom performs; `reload` loads this one. jsdom loads no document, so the calls that
 * would are recorded instead.
 */
function recordLoads(): void {
  loads = [];
  const fake: Record<string, unknown> = {
    assign(target: string) {
      const next = new URL(target, realLocation.href);
      const fragmentOnly =
        next.hash !== "" && withoutFragment(next) === withoutFragment(new URL(realLocation.href));
      if (fragmentOnly) realLocation.assign(target);
      else loads.push(next.href);
    },
    reload() {
      loads.push(realLocation.href);
    },
    toString: () => realLocation.href,
  };
  for (const key of [
    "href",
    "origin",
    "protocol",
    "host",
    "hostname",
    "port",
    "pathname",
    "search",
    "hash",
  ] as const) {
    Object.defineProperty(fake, key, { get: () => realLocation[key], enumerable: true });
  }
  vi.stubGlobal("location", fake);
}

let root: ReturnType<typeof temporaryDirectory>;
let opened: ProjectAuth[];
const mounted: { dispose: () => void }[] = [];
const realFetch = globalThis.fetch;
let restoreDom: (() => void) | undefined;
const stateDirectory = () => `${root.path}/auth`;

beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
beforeEach(() => {
  root = temporaryDirectory();
  opened = [];
  history.replaceState(null, "", "/");
  recordLoads();
});
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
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

interface Seen {
  readonly path: string;
  readonly body: unknown;
}

/**
 * The page's `fetch`, as a browser on this origin sends it: its cookies, and the `Origin` of a
 * same-origin POST. `after` runs once an answer's cookies are kept, before the caller sees it.
 */
function wire(
  auth: ProjectAuth,
  jar: CookieJar,
  options: {
    readonly answer?: (path: string) => Response | undefined;
    readonly after?: (path: string) => Promise<void>;
  } = {},
): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, ORIGIN);
    seen.push({
      path: url.pathname,
      body: typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
    });
    const canned = options.answer?.(url.pathname);
    if (canned !== undefined) return canned;
    const headers = new Headers(init.headers);
    headers.set("host", url.host);
    if (jar.header !== "") headers.set("cookie", jar.header);
    if (init.method === "POST") headers.set("origin", ORIGIN);
    const response = await auth.handle(new Request(url, { ...init, headers }), freshClient());
    jar.take(response);
    await options.after?.(url.pathname);
    return response;
  }) as typeof fetch;
  return seen;
}

async function render(fn: () => JSX.Element): Promise<HTMLElement> {
  const m = mount(fn);
  mounted.push(m);
  flush();
  await tick();
  return m.host;
}

const text = (host: HTMLElement) => host.textContent ?? "";
const alerts = (host: HTMLElement) =>
  [...host.querySelectorAll('[role="alert"], [role="status"]')].map(
    (element) => element.textContent ?? "",
  );
const said = (host: HTMLElement, words: string) =>
  vi.waitFor(() => expect(alerts(host).join("\n")).toContain(words));
/** Waits for the one document load to `path`, and forgets it. */
async function arrived(path = ARRIVED): Promise<void> {
  await vi.waitFor(() => expect(loads).toEqual([new URL(path, ORIGIN).href]));
  loads = [];
}

function buttonIn(scope: ParentNode, label: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll("button")].filter(
    (button) => button.textContent?.trim() === label,
  );
  expect(found, `button ${label}`).toHaveLength(1);
  return found[0]!;
}

/** The form whose submit button reads `label`. */
function formOf(host: HTMLElement, label: string): HTMLFormElement {
  const form = [...host.querySelectorAll("form")].find((candidate) =>
    [...candidate.querySelectorAll('button[type="submit"]')].some(
      (button) => button.textContent?.trim() === label,
    ),
  );
  if (form === undefined) throw new Error(`no form submitted by ${label}`);
  return form;
}

function input(form: HTMLFormElement, label: string): HTMLInputElement {
  const found = [...form.querySelectorAll("label")].find(
    (element) => element.textContent?.trim() === label,
  );
  if (found === undefined) throw new Error(`no ${label} field`);
  return form.ownerDocument.getElementById(found.htmlFor) as HTMLInputElement;
}

const labels = (form: HTMLFormElement) =>
  [...form.querySelectorAll("label")].map((element) => element.textContent?.trim());

/** Types each value, then submits with the form's own button, as a visitor does. */
async function fill(
  host: HTMLElement,
  submit: string,
  values: Readonly<Record<string, string>>,
): Promise<void> {
  const form = formOf(host, submit);
  for (const [label, value] of Object.entries(values)) {
    const field = input(form, label);
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
  flush();
  buttonIn(form, submit).click();
  flush();
  await tick();
}

/** Waits out a request: the form disables its buttons while one runs. Resend's countdown is not one. */
const settled = (host: HTMLElement) =>
  vi.waitFor(() =>
    expect(
      [...host.querySelectorAll("button:disabled")].filter(
        (button) => !button.textContent?.includes("Send a new code in"),
      ),
    ).toEqual([]),
  );

const signedInAs = async (auth: ProjectAuth, jar: CookieJar) => {
  const response = await call(auth, "/get-session", { cookie: jar.header });
  const body = (await response.json()) as { user: { email: string } } | null;
  return body?.user.email ?? null;
};

const credentials = () =>
  storeRows(stateDirectory(), `SELECT 1 AS n FROM account WHERE providerId = 'credential'`);

async function adminLinkJar(auth: ProjectAuth): Promise<CookieJar> {
  const link = (await auth.issueAdminLink())!;
  return new CookieJar().take(
    await auth.handle(
      new Request(`${ORIGIN}${link}`, { headers: { host: new URL(ORIGIN).host } }),
      freshClient(),
    ),
  );
}

/** The invite cookie of a live invite, which the seeded admin makes. */
async function inviteJar(auth: ProjectAuth): Promise<CookieJar> {
  const [admin] = storeRows(stateDirectory(), `SELECT id FROM "user"`) as { id: string }[];
  const made = await auth.accounts.createInvite(admin!.id, {
    email: null,
    role: null,
    lifetimeMs: 60 * 60 * 1000,
  });
  if (made.kind !== "done" || made.createdInvite === undefined) throw new Error(made.kind);
  return new CookieJar().take(
    await auth.handle(
      new Request(`${ORIGIN}${made.createdInvite.link}`, {
        headers: { host: new URL(ORIGIN).host },
      }),
      freshClient(),
    ),
  );
}

const ready = (host: HTMLElement) =>
  vi.waitFor(() => expect(text(host)).not.toContain("Loading sign-in options"));

describe("SignInForm states", () => {
  it("with no admin yet, points at the admin link and offers no form", async () => {
    const { auth } = await open({ signup: "invite" });
    wire(auth, new CookieJar());
    const host = await render(() => <SignInForm returnPath={ARRIVED} heading="Members" />);
    await ready(host);
    expect(host.querySelector("h2")?.textContent).toBe("Members");
    expect(text(host)).toContain("This project has no admin yet. Open the admin link printed");
    expect(host.querySelector("form")).toBeNull();
    expect(host.querySelector("button")).toBeNull();
  });

  it("with mail off, signs in with a password and lands on returnPath", async () => {
    const { auth } = await open({ signup: "invite" });
    await seedAdmin(auth);
    const jar = new CookieJar();
    const seen = wire(auth, jar);
    const host = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(host);
    expect(host.querySelector("h2")?.textContent).toBe("Sign in");
    // Invite-only with no invite held: no Create account, no Name.
    expect(host.querySelector('[aria-label="Account"]')).toBeNull();
    expect(labels(formOf(host, "Sign in"))).toEqual(["Email", "Password"]);

    await fill(host, "Sign in", { Email: "admin@example.test", Password: "wrong password here" });
    await said(host, "Invalid email or password");
    expect(loads).toEqual([]);
    await settled(host);

    await fill(host, "Sign in", { Email: " admin@example.test ", Password: PASSWORD });
    await arrived();
    expect(await signedInAs(auth, jar)).toBe("admin@example.test");
    expect(seen.filter(({ path }) => path.endsWith("/sign-in/email")).at(-1)?.body).toEqual({
      email: "admin@example.test",
      password: PASSWORD,
    });
  });

  it("with mail off, Create account sends the trimmed Name, and a known code shows fixed words", async () => {
    const { auth } = await open({ signup: "open" });
    await seedAdmin(auth);
    const jar = new CookieJar();
    const seen = wire(auth, jar);
    const host = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(host);
    expect(labels(formOf(host, "Sign in"))).toEqual(["Email", "Password"]);
    // The pair is a tab list; the password form is the selected tab's panel.
    const account = host.querySelector('[aria-label="Account"]')!;
    expect(account.getAttribute("role")).toBe("tablist");
    expect(formOf(host, "Sign in").closest('[role="tabpanel"]')).not.toBeNull();
    buttonIn(account, "Create account").click();
    flush();
    expect(buttonIn(account, "Create account").getAttribute("aria-selected")).toBe("true");
    const form = formOf(host, "Create account");
    expect(labels(form)).toEqual(["Email", "Name", "Password"]);
    expect(text(form)).toContain("Optional. Leave blank and other members see your email.");
    expect(input(form, "Name").maxLength).toBe(256);
    expect(input(form, "Password").autocomplete).toBe("new-password");

    // Typed past `maxlength` by a script: the gateway refuses KST_ACCOUNT_DETAILS_TOO_LONG, and the form shows its words.
    await fill(host, "Create account", {
      Email: "long@example.test",
      Name: "n".repeat(257),
      Password: PASSWORD,
    });
    await said(
      host,
      `${SIGN_IN_MESSAGES.KST_ACCOUNT_DETAILS_TOO_LONG} (KST_ACCOUNT_DETAILS_TOO_LONG)`,
    );
    expect(
      storeRows(stateDirectory(), `SELECT 1 FROM "user" WHERE email = 'long@example.test'`),
    ).toEqual([]);
    await settled(host);

    await fill(host, "Create account", {
      Email: "new@example.test",
      Name: "  New Person ",
      Password: PASSWORD,
    });
    await arrived();
    expect(await signedInAs(auth, jar)).toBe("new@example.test");
    expect(seen.filter(({ path }) => path.endsWith("/sign-up/email")).at(-1)?.body).toEqual({
      email: "new@example.test",
      password: PASSWORD,
      name: "New Person",
    });
    expect(
      storeRows(stateDirectory(), `SELECT name FROM "user" WHERE email = 'new@example.test'`),
    ).toEqual([{ name: "New Person" }]);
  });

  it("with an admin link held and mail off, creates the admin with a blank Name stored empty", async () => {
    const { auth } = await open({ signup: "invite" });
    const jar = await adminLinkJar(auth);
    const seen = wire(auth, jar);
    const host = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(host);
    expect(text(host)).toContain(
      "Admin link accepted. Create an account to use it: this account will administer this project.",
    );
    // An invite held with mail off opens on Create account.
    await fill(host, "Create account", { Email: "admin@example.test", Password: PASSWORD });
    await arrived();
    expect(seen.find(({ path }) => path.endsWith("/sign-up/email"))?.body).toEqual({
      email: "admin@example.test",
      password: PASSWORD,
      name: "",
    });
    expect(storeRows(stateDirectory(), `SELECT name FROM "user"`)).toEqual([{ name: "" }]);
  });

  it("with mail on, sends a code, shows a wrong one, resends, and signs in with the Name", async () => {
    const { auth, readCode, lines } = await open({ mail: "console", signup: "open" });
    await seedAdminByCode(auth, readCode);
    const jar = new CookieJar();
    const seen = wire(auth, jar);
    const host = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(host);
    expect(text(host)).toContain("Email code: sign in or create an account");
    const send = formOf(host, "Send code");
    expect(labels(send)).toEqual(["Email", "Name"]);
    expect(text(send)).toContain(
      "Optional, used only for a new account. Leave blank and other members see your email.",
    );
    // With mail on an account starts from a code: the password form only signs in.
    expect(host.querySelector('[aria-label="Account"]')).toBeNull();

    await fill(host, "Send code", { Email: "coder@example.test", Name: " Ada " });
    await vi.waitFor(() =>
      expect(text(host)).toContain(
        "If coder@example.test can sign in here, a code is on its way to it.",
      ),
    );
    expect(seen.at(-1)?.body).toEqual({ email: "coder@example.test", type: "sign-in" });
    await settled(host);
    expect(input(formOf(host, "Sign in"), "Email").value).toBe("coder@example.test");
    // The code stage enters forward, its code is the catalog OTPField, and focus is on it.
    expect(formOf(host, "Sign in").className).toContain("animate-step-body-forward");
    expect(
      input(formOf(host, "Sign in"), "Code").closest("[data-kb-otp-field-root]"),
    ).not.toBeNull();
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(input(formOf(host, "Sign in"), "Code")),
    );

    // A complete code is sent without pressing Sign in.
    const typed = input(formOf(host, "Sign in"), "Code");
    typed.value = "000000";
    typed.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    await said(host, "Invalid OTP");
    await settled(host);
    // The refused code marks its slots until the next keystroke.
    expect(host.querySelectorAll(".border-destructive")).toHaveLength(6);

    // Resend counts down from the sent code, then opens.
    const counting = [...host.querySelectorAll("button")].find((button) =>
      /^Send a new code in 0:[0-3]\d$/u.test(button.textContent?.trim() ?? ""),
    );
    expect(counting?.disabled).toBe(true);
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
    await vi.waitFor(() => expect(buttonIn(host, "Send a new code").disabled).toBe(false), {
      timeout: 2000,
    });
    later.mockRestore();
    const before = lines.length;
    buttonIn(host, "Send a new code").click();
    await said(host, "If coder@example.test can sign in here, a new code is on its way to it.");
    expect(lines.length).toBe(before + 1);
    await settled(host);

    await fill(host, "Sign in", { Code: readCode() });
    await vi.waitFor(() => expect(text(host)).toContain("You are signed in. Set a password"));
    expect(seen.find(({ path }) => path.endsWith("/sign-in/email-otp"))?.body).toEqual({
      email: "coder@example.test",
      otp: "000000",
      name: "Ada",
    });
    expect(await signedInAs(auth, jar)).toBe("coder@example.test");
    expect(
      storeRows(stateDirectory(), `SELECT name FROM "user" WHERE email = 'coder@example.test'`),
    ).toEqual([{ name: "Ada" }]);
  });

  it("with mail on and an invite held, notes the invite and offers the code form first", async () => {
    const { auth, readCode } = await open({ mail: "console", signup: "invite" });
    await seedAdminByCode(auth, readCode);
    const jar = await inviteJar(auth);
    wire(auth, jar);
    const host = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(host);
    expect(alerts(host)).toEqual(["You have an invite. Enter your email to get a code."]);
    const forms = [...host.querySelectorAll("form")];
    expect(forms[0]).toBe(formOf(host, "Send code"));
    expect(labels(forms[0]!)).toEqual(["Email", "Name"]);
    expect(forms[1]).toBe(formOf(host, "Sign in"));

    await fill(host, "Send code", { Email: "invited@example.test", Name: "Ivy" });
    await vi.waitFor(() => expect(formOf(host, "Sign in")).toBeDefined());
    await settled(host);
    await fill(host, "Sign in", { Code: readCode() });
    await vi.waitFor(() => expect(formOf(host, "Set password")).toBeDefined());
    expect(
      storeRows(stateDirectory(), `SELECT name FROM "user" WHERE email = 'invited@example.test'`),
    ).toEqual([{ name: "Ivy" }]);
  });

  it("goes Back from code entry to the methods", async () => {
    const { auth, readCode } = await open({ mail: "console", signup: "invite" });
    await seedAdminByCode(auth, readCode);
    wire(auth, new CookieJar());
    const host = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(host);
    // Invite-only and no invite: no Name on the code form.
    expect(text(host)).toContain("Email code");
    expect(labels(formOf(host, "Send code"))).toEqual(["Email"]);
    await fill(host, "Send code", { Email: "stranger@example.test" });
    await vi.waitFor(() =>
      expect(text(host)).toContain("If stranger@example.test can sign in here"),
    );
    await settled(host);
    buttonIn(host, "Back").click();
    flush();
    expect(formOf(host, "Send code")).toBeDefined();
    expect(alerts(host)).toEqual([]);
  });

  it("offers a password after a code sign-in; setting one lands, and the password signs in", async () => {
    const { auth, readCode } = await open({ mail: "console", signup: "open" });
    await seedAdminByCode(auth, readCode);
    const jar = new CookieJar();
    wire(auth, jar);
    const host = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(host);
    await fill(host, "Send code", { Email: "offer@example.test" });
    await vi.waitFor(() => expect(formOf(host, "Sign in")).toBeDefined());
    await settled(host);
    await fill(host, "Sign in", { Code: readCode() });
    await vi.waitFor(() => expect(formOf(host, "Set password")).toBeDefined());
    expect(buttonIn(host, "Skip")).toBeDefined();
    await settled(host);
    await fill(host, "Set password", { Password: PASSWORD });
    await arrived();
    expect(credentials()).toHaveLength(1);

    jar.take(await call(auth, "/sign-out", { body: {}, cookie: jar.header }));
    expect(await signedInAs(auth, jar)).toBeNull();
    history.replaceState(null, "", "/");
    const again = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(again);
    await fill(again, "Sign in", { Email: "offer@example.test", Password: PASSWORD });
    await arrived();
    expect(await signedInAs(auth, jar)).toBe("offer@example.test");
  });

  it("skipping the password offer lands signed in with no password", async () => {
    const { auth, readCode } = await open({ mail: "console", signup: "open" });
    await seedAdminByCode(auth, readCode);
    const jar = new CookieJar();
    wire(auth, jar);
    const host = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(host);
    await fill(host, "Send code", { Email: "skipper@example.test" });
    await vi.waitFor(() => expect(formOf(host, "Sign in")).toBeDefined());
    await settled(host);
    await fill(host, "Sign in", { Code: readCode() });
    await vi.waitFor(() => expect(formOf(host, "Set password")).toBeDefined());
    await settled(host);
    buttonIn(host, "Skip").click();
    await arrived();
    expect(await signedInAs(auth, jar)).toBe("skipper@example.test");
    expect(credentials()).toEqual([]);
  });

  it("loads a document when returnPath is this page, with or without a fragment", async () => {
    const { auth } = await open({ signup: "invite" });
    await seedAdmin(auth);
    wire(auth, new CookieJar());
    const here = "/tasks?view=mine#top";
    // Assigning any of these from `here` would only scroll, or do nothing, and keep the document.
    for (const [returnPath, lands] of [
      [undefined, "/tasks?view=mine"],
      ["/tasks?view=mine", "/tasks?view=mine"],
      ["/tasks?view=mine#done", "/tasks?view=mine#done"],
      [here, here],
    ] as const) {
      history.replaceState(null, "", here);
      const host = await render(() => <SignInForm returnPath={returnPath} />);
      await ready(host);
      await fill(host, "Sign in", { Email: "admin@example.test", Password: PASSWORD });
      await arrived(lands);
    }
  });

  it("shows one button per OIDC provider and goes where the route answers", async () => {
    const providers = ["idp", "corp"].map((id) => ({
      id,
      discoveryUrl: "http://127.0.0.1:9/",
      clientId: "c",
      clientSecret: "s",
    }));
    const { auth } = await open({ oidc: providers });
    await seedAdmin(auth);
    // The provider is unreachable here, so the start route's answer is canned; the view is real.
    const seen = wire(auth, new CookieJar(), {
      answer: (path) =>
        path.endsWith("/sign-in/social")
          ? Response.json({ url: "https://idp.example/authorize" })
          : undefined,
    });
    const host = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(host);
    expect(text(host)).toContain("Single sign-on");
    expect(buttonIn(host, "Continue with corp")).toBeDefined();
    buttonIn(host, "Continue with idp").click();
    await arrived("https://idp.example/authorize");
    expect(seen.at(-1)?.body).toEqual({ provider: "idp", callbackURL: ARRIVED });
  });

  it("refuses to go to a provider address that is not http(s)", async () => {
    const { auth } = await open({
      oidc: [{ id: "idp", discoveryUrl: "http://127.0.0.1:9/", clientId: "c", clientSecret: "s" }],
    });
    await seedAdmin(auth);
    wire(auth, new CookieJar(), {
      answer: (path) =>
        path.endsWith("/sign-in/social")
          ? Response.json({ url: "javascript:alert(1)" })
          : undefined,
    });
    const host = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(host);
    buttonIn(host, "Continue with idp").click();
    await said(host, "The provider answered without an address to continue to.");
    expect(loads).toEqual([]);
  });

  it("defaults returnPath to the current path and search and drops one the gateway would refuse", async () => {
    const { auth } = await open({
      oidc: [{ id: "idp", discoveryUrl: "http://127.0.0.1:9/", clientId: "c", clientSecret: "s" }],
    });
    await seedAdmin(auth);
    history.replaceState(null, "", "/tasks?view=mine#top");
    const seen = wire(auth, new CookieJar(), {
      answer: (path) =>
        path.endsWith("/sign-in/social") ? Response.json({ url: "javascript:x" }) : undefined,
    });
    const current = await render(() => <SignInForm />);
    const refused = await render(() => <SignInForm returnPath="//evil.example" />);
    await ready(current);
    await ready(refused);
    buttonIn(current, "Continue with idp").click();
    await said(current, "without an address");
    buttonIn(refused, "Continue with idp").click();
    await said(refused, "without an address");
    expect(
      seen.filter(({ path }) => path.endsWith("/sign-in/social")).map(({ body }) => body),
    ).toEqual([
      { provider: "idp", callbackURL: "/tasks?view=mine" },
      { provider: "idp", callbackURL: "/" },
    ]);
  });
});

describe("SignInForm faults", () => {
  it("says accounts are not enabled when the view answers 404", async () => {
    globalThis.fetch = (async () =>
      Response.json({ code: "project-artifact-refused" }, { status: 404 })) as typeof fetch;
    const host = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(host);
    expect(text(host)).toContain("Accounts are not enabled for this project.");
    expect(text(host)).toContain("auth.enabled");
    expect(host.querySelector("form")).toBeNull();
    expect(host.querySelector("a")).toBeNull();
  });

  it("shows the store message on KST_ACCOUNT_STORE_UNAVAILABLE, a neutral one on a plain 503, and links the gateway page", async () => {
    const { auth } = await open();
    // A closed store: every read faults, as `@karst/auth`'s store-fault tests make one.
    auth.close();
    opened.pop();
    wire(auth, new CookieJar());
    const coded = await render(() => <SignInForm returnPath="/tasks?view=mine" />);
    await ready(coded);
    expect(alerts(coded)).toEqual([`${STORE_UNAVAILABLE_MESSAGE} (KST_ACCOUNT_STORE_UNAVAILABLE)`]);
    expect(coded.querySelector("a")?.getAttribute("href")).toBe(
      `/__karst/sign-in?return=${encodeURIComponent("/tasks?view=mine")}`,
    );
    expect(coded.querySelector("form")).toBeNull();

    globalThis.fetch = (async () =>
      new Response("Service unavailable", { status: 503 })) as unknown as typeof fetch;
    const plain = await render(() => <SignInForm returnPath={ARRIVED} />);
    await ready(plain);
    expect(alerts(plain)).toEqual(["Sign-in is unavailable right now. The server answered 503."]);
    expect(plain.querySelector("a")?.getAttribute("href")).toBe(
      `/__karst/sign-in?return=${encodeURIComponent(ARRIVED)}`,
    );
  });
});

describe("SignInForm as a Show's fallback", () => {
  it("survives a refetch that unmounts it before the password offer, and the next code sign-in offers again", async () => {
    const { auth, readCode } = await open({ mail: "console", signup: "open" });
    await seedAdminByCode(auth, readCode);
    const jar = new CookieJar();
    const [user, setUser] = createSignal<string | null>(null);
    // The shell's user watch: a call that can change the user refetches, here before the form's
    // own `await` resumes, so the Show swaps the form out mid-flow.
    const seen = wire(auth, jar, {
      after: async (path) => {
        if (path.endsWith("/get-session") || path.endsWith("/sign-in-view")) return;
        setUser(await signedInAs(auth, jar));
        flush();
      },
    });
    const host = await render(() => (
      <Show when={user()} fallback={<SignInForm returnPath={ARRIVED} />}>
        {(email) => <p data-signed-in>{email()}</p>}
      </Show>
    ));
    await ready(host);
    await fill(host, "Send code", { Email: "member@example.test" });
    await vi.waitFor(() => expect(formOf(host, "Sign in")).toBeDefined());
    await settled(host);
    await fill(host, "Sign in", { Code: readCode() });

    await vi.waitFor(() =>
      expect(host.querySelector("[data-signed-in]")?.textContent).toBe("member@example.test"),
    );
    // The unmounted form finishes its look and stops, with nothing to show it in.
    await vi.waitFor(() => expect(seen.at(-1)?.path).toBe(`${AUTH_BASE_PATH}/list-accounts`));
    await tick();
    expect(host.querySelector("form")).toBeNull();
    expect(text(host)).not.toContain("Set a password");
    expect(loads).toEqual([]);
    // The sign-in holds, with no password set.
    expect(await signedInAs(auth, jar)).toBe("member@example.test");
    expect(credentials()).toEqual([]);

    jar.take(await call(auth, "/sign-out", { body: {}, cookie: jar.header }));
    setUser(null);
    flush();
    // The next code sign-in, on a form nothing swaps out, offers the password again.
    wire(auth, jar);
    await ready(host);
    await fill(host, "Send code", { Email: "member@example.test" });
    await vi.waitFor(() => expect(formOf(host, "Sign in")).toBeDefined());
    await settled(host);
    await fill(host, "Sign in", { Code: readCode() });
    await vi.waitFor(() => expect(formOf(host, "Set password")).toBeDefined());
  });
});
