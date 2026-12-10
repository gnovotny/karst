// `/__karst/sign-in` through `handle`: the methods it offers, what it refuses to show, and what it
// will not echo; and `/__karst/auth/sign-in-view`, the same view as JSON.
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inviteCookie, inviteTokenHash, newInviteToken } from "../src/invite.js";
import {
  openProjectAuth,
  type ProjectAuth,
  type ProjectAuthOptions,
  type SignInView,
} from "../src/index.js";
import {
  call,
  freshClient,
  openAdminLink,
  seedAdmin,
  storeCookiePrefix,
  temporaryDirectory,
} from "./support.js";

const ORIGIN = "http://127.0.0.1:4173";
const PAYLOAD = "<script>alert(1)</script>";

let root: ReturnType<typeof temporaryDirectory>;
let opened: ProjectAuth[];
const stateDirectory = () => `${root.path}/auth`;

beforeEach(() => {
  root = temporaryDirectory();
  opened = [];
});
afterEach(() => {
  for (const auth of opened) auth.close();
  root.remove();
});

async function open(overrides: Partial<ProjectAuthOptions> = {}): Promise<ProjectAuth> {
  const auth = await openProjectAuth({
    stateDirectory: stateDirectory(),
    signup: "invite",
    writeTerminal: () => {},
    ...overrides,
  });
  opened.push(auth);
  return auth;
}

/** A project that has an admin, opened with the methods under test: the admin is made on passwords. */
async function ownedProject(overrides: Partial<ProjectAuthOptions> = {}): Promise<ProjectAuth> {
  const seeding = await open({ signup: "open" });
  await seedAdmin(seeding);
  seeding.close();
  opened.pop();
  return open(overrides);
}

const IDP = { id: "idp", discoveryUrl: "http://127.0.0.1:9/", clientId: "c", clientSecret: "s" };

async function fetchPage(auth: ProjectAuth, query = "", cookie?: string) {
  const response = await auth.handle(
    new Request(`${ORIGIN}/__karst/sign-in${query}`, {
      headers: { host: "127.0.0.1:4173", ...(cookie === undefined ? {} : { cookie }) },
    }),
    freshClient(),
  );
  const html = await response.text();
  // The markup without the executable script, whose source names every control it can reveal.
  return { response, html, markup: html.replace(/<script nonce[\s\S]*$/u, "") };
}

const escapeForAssertion = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const search = (params: Record<string, string>) => `?${new URLSearchParams(params).toString()}`;

interface PageConfig {
  next: string;
  mode: string;
}

function configOf(html: string): PageConfig {
  const match = /<script type="application\/json" id="config">([^<]*)<\/script>/u.exec(html);
  if (match === null) throw new Error("no config block");
  return JSON.parse(match[1]!) as PageConfig;
}

const scriptOf = (html: string) =>
  /<script nonce="([^"]+)">([\s\S]*)<\/script>/u.exec(html) ?? undefined;

/** An invite beside the running instance, and the cookie that holds it. */
async function plantInvite(
  role: "admin" | null | "author",
  expiresAt = Date.now() + 60_000,
): Promise<string> {
  const token = newInviteToken();
  const database = new DatabaseSync(`${stateDirectory()}/accounts.sqlite`);
  database
    .prepare(
      "INSERT INTO invite (token_hash, id, email, role, expires_at, used_at, created_at) VALUES (?1, ?1, NULL, ?, ?, NULL, ?)",
    )
    .run(await inviteTokenHash(token), role, expiresAt, Date.now());
  database.close();
  const cookies = inviteCookie(await storeCookiePrefix(stateDirectory()), false);
  return cookies.set(token).split(";", 1)[0]!;
}

describe("offered methods", () => {
  it("offers password sign-in alone on an invite-only project with no invite", async () => {
    const { response, markup: html } = await fetchPage(await ownedProject());
    expect(response.status).toBe(200);
    expect(html).toContain('id="password-form"');
    expect(html).not.toContain('data-mode="sign-up"');
    expect(html).not.toContain("Create account");
    expect(html).not.toContain('id="code-send"');
    expect(html).not.toContain('id="code-enter"');
    expect(html).not.toContain("data-provider");
    expect(configOf(html)).toEqual({ next: "/", mode: "sign-in" });
  });

  it("offers Create account with open sign-up", async () => {
    const { markup: html } = await fetchPage(await ownedProject({ signup: "open" }));
    expect(html).toContain('data-mode="sign-up"');
    expect(html).toContain('data-mode="sign-in"');
    expect(configOf(html).mode).toBe("sign-in");
  });

  it("with mail on, offers a code and a password sign-in, and no password sign-up", async () => {
    const { markup: html } = await fetchPage(
      await ownedProject({ mail: "console", signup: "open" }),
    );
    expect(html).toContain('id="password-form"');
    expect(html).toContain('id="code-send"');
    expect(html).toContain('id="code-enter"');
    expect(html).not.toContain("data-mode");
    expect(html).not.toContain("data-provider");
    expect(configOf(html).mode).toBe("sign-in");
  });

  const BLANK_NAME_HINT = "Leave blank and other members see your email.";
  const nameInputs = (html: string) => html.match(/<input name="name"[^>]*>/gu) ?? [];

  it.each([
    ["mail off", {}, '<label id="sign-up-name" hidden>Name', `Optional. ${BLANK_NAME_HINT}`],
    [
      "mail on",
      { mail: "console" as const },
      '<label id="code-name">Name',
      `Optional, used only for a new account. ${BLANK_NAME_HINT}`,
    ],
  ])(
    "with %s, offers one optional Name input where an account can be created",
    async (_label, methods, label, hint) => {
      const { markup: html } = await fetchPage(await ownedProject({ ...methods, signup: "open" }));
      expect(nameInputs(html)).toEqual([
        '<input name="name" type="text" autocomplete="name" maxlength="256">',
      ]);
      expect(html).toContain(label);
      expect(html).toContain(hint);
    },
  );

  it.each([
    ["mail off", {}],
    ["mail on", { mail: "console" as const }],
  ])("with %s, offers no Name input where no account can be created", async (_label, methods) => {
    const { markup: html } = await fetchPage(await ownedProject(methods));
    expect(nameInputs(html)).toEqual([]);
    expect(html).not.toContain(BLANK_NAME_HINT);
  });

  it("posts every form, so a plain submit cannot put a password in the URL", async () => {
    const { markup: html } = await fetchPage(await ownedProject({ mail: "console", oidc: [IDP] }));
    const forms = html.match(/<form[^>]*>/gu)!;
    expect(forms.length).toBe(4);
    for (const form of forms) expect(form).toContain('method="post"');
  });

  it("answers such a plain submit 404, echoing nothing", async () => {
    const auth = await ownedProject();
    const response = await auth.handle(
      new Request(`${ORIGIN}/__karst/sign-in`, {
        method: "POST",
        headers: {
          host: "127.0.0.1:4173",
          origin: ORIGIN,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "email=a%40example.test&password=hunter2hunter2",
      }),
      freshClient(),
    );
    expect(response.status).toBe(404);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await response.text()).toBe("auth-route-not-found");
  });

  it("hides OIDC where the route would answer KST_OIDC_ORIGIN_INSECURE, and shows it where it would not", async () => {
    const auth = await ownedProject({ oidc: [IDP], advertisedOrigin: "https://app.example" });
    const at = async (origin: string) => {
      const response = await auth.handle(
        new Request(`${origin}/__karst/sign-in`, { headers: { host: new URL(origin).host } }),
        freshClient(),
      );
      return response.text();
    };
    expect(await at("http://192.168.1.50:4173")).not.toContain("data-provider=");
    expect(await at("http://127.0.0.1:4173")).toContain('data-provider="idp"');
    expect(await at("https://app.example")).toContain('data-provider="idp"');
  });

  it("adds one button per OIDC provider", async () => {
    const other = { ...IDP, id: "corp-sso" };
    const { markup: html } = await fetchPage(await ownedProject({ oidc: [IDP, other] }));
    expect(html).toContain('id="password-form"');
    expect(html).not.toContain('id="code-send"');
    expect(html.match(/data-provider="([^"]+)"/gu)).toEqual([
      'data-provider="idp"',
      'data-provider="corp-sso"',
    ]);
  });

  it("escapes a provider id", async () => {
    const hostile = { ...IDP, id: 'a"><img src=x>' };
    const { markup: html } = await fetchPage(await ownedProject({ oidc: [hostile] }));
    expect(html).toContain('data-provider="a&quot;&gt;&lt;img src=x&gt;"');
    expect(html).not.toContain("<img");
  });
});

describe("before an admin exists", () => {
  it("names the terminal's admin link and offers no form, whatever is configured", async () => {
    const auth = await open({ mail: "console", oidc: [IDP] });
    const { response, html: full, markup: html } = await fetchPage(auth);
    expect(response.status).toBe(200);
    expect(html).toContain("admin link printed in the terminal");
    for (const absent of ["<form", "<button", "data-provider", "<script nonce"]) {
      expect(full).not.toContain(absent);
    }
  });

  it("with mail on and the link held, offers the code first", async () => {
    const auth = await open({ mail: "console", oidc: [IDP] });
    const cookie = await openAdminLink(auth, (await auth.issueAdminLink())!);
    const { markup: html } = await fetchPage(auth, "", cookie);
    expect(html).toContain("Admin link accepted");
    expect(html).not.toContain("admin link printed in the terminal");
    expect(html.indexOf('id="code-send"')).toBeLessThan(html.indexOf('id="password-form"'));
    expect(html).toContain('data-provider="idp"');
    expect(html).not.toContain("data-mode");
    expect(configOf(html).mode).toBe("sign-in");
  });

  it("with mail off and the link held, starts at sign-up and keeps sign-in", async () => {
    const auth = await open();
    const cookie = await openAdminLink(auth, (await auth.issueAdminLink())!);
    const { markup: html } = await fetchPage(auth, "", cookie);
    expect(html).toContain('data-mode="sign-in"');
    expect(html).toContain('data-mode="sign-up"');
    expect(configOf(html).mode).toBe("sign-up");
  });

  it("shows no form for an invite that is not the admin's, which admits nobody yet", async () => {
    const auth = await open();
    const cookie = await plantInvite("author");
    const { html } = await fetchPage(auth, "", cookie);
    expect(html).toContain("admin link printed in the terminal");
    expect(html).not.toContain("<form");
  });

  it("does not take an expired or unknown invite cookie for a held one", async () => {
    const auth = await open();
    const expired = await plantInvite("admin", Date.now() - 1000);
    expect((await fetchPage(auth, "", expired)).markup).toContain(
      "admin link printed in the terminal",
    );
    const unknown = `${expired.split("=", 1)[0]}=not-a-token`;
    expect((await fetchPage(auth, "", unknown)).markup).toContain(
      "admin link printed in the terminal",
    );
  });
});

describe("with an admin", () => {
  it("says what a held invite is for and starts at sign-up", async () => {
    const auth = await ownedProject();
    const cookie = await plantInvite(null);
    const { markup: html } = await fetchPage(auth, "", cookie);
    expect(html).toContain("You have an invite");
    expect(html).toContain('data-mode="sign-in"');
    expect(configOf(html).mode).toBe("sign-up");
  });

  it("starts at sign-in without an invite, and says nothing about the terminal", async () => {
    const { markup: html } = await fetchPage(await ownedProject());
    expect(html).not.toContain("You have an invite");
    expect(html).not.toContain("admin link");
    expect(configOf(html).mode).toBe("sign-in");
  });
});

describe("the admin link", () => {
  it("shows a dead ?invite= as KST_INVITE_LINK_INVALID with status 400 and sets no cookie", async () => {
    const auth = await ownedProject();
    const { response, markup: html } = await fetchPage(auth, "?invite=not-a-token");
    expect(response.status).toBe(400);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(html).toContain("invalid, expired, used, or for another email address");
    expect(html).toContain("(KST_INVITE_LINK_INVALID)");
    expect(html).not.toContain("not-a-token");
    expect(html).toContain('id="password-form"');
  });

  it("still refuses to show a form before the admin exists", async () => {
    const { response, markup: html } = await fetchPage(await open(), "?invite=not-a-token");
    expect(response.status).toBe(400);
    expect(html).toContain("(KST_INVITE_LINK_INVALID)");
    expect(html).toContain("admin link printed in the terminal");
    expect(html).not.toContain("<form");
  });
});

describe("return", () => {
  const refused: readonly (readonly [label: string, value: string])[] = [
    ["protocol-relative", "//evil.example"],
    ["protocol-relative with a path", "//evil.example/x"],
    ["slash then backslash", "/\\evil.example"],
    ["backslash first", "\\evil.example"],
    ["tab after the slash", "/\t/evil.example"],
    ["newline after the slash", "/\n/evil.example"],
    ["carriage return after the slash", "/\r/evil.example"],
    ["tab before the path", "\t/ok"],
    ["leading space", " /ok"],
    ["a space inside", "/a b"],
    ["NUL", "/a\u0000b"],
    ["DEL", "/a\u007fb"],
    ["a C1 control", "/a\u0085b"],
    ["line separator", "/a\u2028b"],
    ["an encoded slash in the path", "/a/b%2Fc"],
    ["an encoded backslash in the path", "/%5c/evil.example"],
    ["a backslash in the path", "/a\\b"],
    ["a dot segment and backslash", "/.\\/evil.example"],
    ["a path that normalises to two slashes", "/.//evil.example"],
    ["the same, further along", "/x/..//evil.example"],
    ["javascript scheme", "javascript:alert(1)"],
    ["data scheme", "data:text/html,x"],
    ["absolute https URL", "https://evil.example/"],
    ["absolute URL of this origin", `${ORIGIN}/ok`],
    ["a bare host", "evil.example"],
    ["a relative path", "app"],
    ["empty", ""],
  ];

  it.each(refused)("drops %s and still loads the page", async (_label, value) => {
    const auth = await ownedProject();
    const { response, html } = await fetchPage(auth, search({ return: value }));
    expect(response.status).toBe(200);
    expect(html).toContain('id="password-form"');
    expect(configOf(html).next).toBe("/");
    if (value.length > 3) expect(html).not.toContain(value);
  });

  const accepted: readonly string[] = [
    "/",
    "/app",
    "/app?x=1&y=2#frag",
    "/app?to=a%2Fb",
    "/%09/not-a-tab",
    "/__karst/helm",
    `/${PAYLOAD}`,
    "/<!--",
    "/-->",
  ];

  it.each(accepted)("embeds %s as given", async (value) => {
    const auth = await ownedProject();
    const { html } = await fetchPage(auth, search({ return: value }));
    expect(configOf(html).next).toBe(value);
  });

  it("is what the library takes as a callbackURL, for everything the page lets through", async () => {
    const auth = await ownedProject({ oidc: [IDP] });
    const social = (callbackURL: string) =>
      call(auth, "/sign-in/social", { body: { provider: "idp", callbackURL } });
    // The library answers 403 to a callbackURL it refuses, as it does to this one the page drops.
    expect((await social("/a/b%2Fc")).status).toBe(403);
    for (const value of accepted) {
      const next = configOf((await fetchPage(auth, search({ return: value }))).html).next;
      expect(next).toBe(value);
      expect((await social(next)).status, value).not.toBe(403);
    }
  });
});

describe("escaping", () => {
  const closes = (html: string) => (html.match(/<script/gu) ?? []).length;

  it.each([
    ["a script", PAYLOAD],
    ["an attribute breakout", `"><img src=x onerror='1'>&amp;`],
    ["a phishing line", "Your account is locked. Call 555-0100."],
    ["a long value", "e".repeat(5000)],
    ["a code that is not an error", "constructor"],
  ])("shows one fixed line for an unknown error: %s", async (_label, value) => {
    const auth = await ownedProject();
    const { html, markup } = await fetchPage(auth, search({ error: value }));
    expect(markup).toContain("Sign-in did not complete. Try again.");
    expect(markup).not.toContain(value);
    expect(markup).not.toContain(escapeForAssertion(value));
    expect(closes(html)).toBe(2);
  });

  it("embeds a hostile return path so that no tag or comment can open or close", async () => {
    const auth = await ownedProject();
    const value = `/</script><script>alert(1)</script><!--<script>`;
    const { html } = await fetchPage(auth, search({ return: value }));
    expect(configOf(html).next).toBe(value);
    expect(html).not.toContain("</script><script>alert");
    expect(html).not.toContain("<!--");
    expect(closes(html)).toBe(2);
  });

  it("keeps a refused return and a hostile error from reaching the script block", async () => {
    const auth = await ownedProject();
    const { html } = await fetchPage(auth, search({ return: `//${PAYLOAD}`, error: PAYLOAD }));
    expect(html).not.toContain(PAYLOAD);
    expect(closes(html)).toBe(2);
  });

  it.each([
    ["account_not_linked", "not linked to that provider"],
    ["KST_OIDC_EMAIL_UNVERIFIED", "has not verified this email address"],
    ["KST_ACCOUNT_STORE_UNAVAILABLE", "account store is unavailable"],
    ["KST_SIGN_UP_REFUSED", "Sign-up"],
    ["KST_INVITE_LINK_INVALID", "invalid, expired, used, or for another email address"],
    ["KST_OIDC_ORIGIN_INSECURE", "OIDC sign-in needs an https advertised origin"],
    ["KST_LOGIN_MAIL_FAILED", "could not be sent"],
    ["KST_ACCOUNT_DETAILS_TOO_LONG", "the name is over 256 characters or the email over 320"],
    ["internal_server_error", "account store is unavailable"],
  ])("names %s in words, with the code after it", async (code, words) => {
    const auth = await ownedProject({ mail: "console" });
    const { html } = await fetchPage(auth, search({ error: code }));
    expect(html).toContain(words);
    expect(html).toContain(`(${code})`);
  });
});

describe("the response", () => {
  it("is uncacheable HTML under a CSP that allows only itself and its own inline code", async () => {
    const { response, html } = await fetchPage(
      await ownedProject({ mail: "console", oidc: [IDP] }),
    );
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const nonce = scriptOf(html)![1]!;
    const policy = response.headers.get("content-security-policy")!;
    expect(policy.split("; ")).toEqual([
      "default-src 'none'",
      `style-src 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
      "connect-src 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ]);
    expect(html).toContain(`<style nonce="${nonce}">`);
  });

  it("uses a new nonce per response", async () => {
    const auth = await ownedProject();
    const first = scriptOf((await fetchPage(auth)).html)![1];
    const second = scriptOf((await fetchPage(auth)).html)![1];
    expect(first).not.toBe(second);
  });

  it("loads nothing from outside and has no inline style or event attributes", async () => {
    const { html } = await fetchPage(await ownedProject({ mail: "console", oidc: [IDP] }));
    expect(html).not.toMatch(/https?:\/\//u);
    expect(html).not.toMatch(/\s(src|href|style|on[a-z]+)=/u);
    expect(html).not.toMatch(/<(link|img|iframe|object|embed)\b/u);
  });

  it("answers from the auth instance alone, with no application behind it", async () => {
    const auth = await open();
    const { response } = await fetchPage(auth);
    expect(response.status).toBe(200);
  });

  it("answers other methods with 404", async () => {
    const auth = await ownedProject();
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await auth.handle(
        new Request(`${ORIGIN}/__karst/sign-in`, {
          method,
          headers: { host: "127.0.0.1:4173", origin: ORIGIN },
        }),
        freshClient(),
      );
      expect(response.status).toBe(404);
    }
  });
});

describe("the view route", () => {
  /** The view and the page for one visitor, from one origin with one cookie. */
  async function viewAndPage(auth: ProjectAuth, cookie?: string, origin = ORIGIN) {
    const at = (path: string) =>
      auth.handle(
        new Request(`${origin}${path}`, {
          headers: { host: new URL(origin).host, ...(cookie === undefined ? {} : { cookie }) },
        }),
        freshClient(),
      );
    const response = await at("/__karst/auth/sign-in-view");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.getSetCookie()).toEqual([]);
    const page = await (await at("/__karst/sign-in")).text();
    return {
      view: (await response.json()) as SignInView,
      markup: page.replace(/<script nonce[\s\S]*$/u, ""),
    };
  }

  /** What the page shows, read back as the view it rendered from. */
  function expectPageRenders(view: SignInView, markup: string) {
    const terminal = markup.includes("admin link printed in the terminal");
    expect(terminal).toBe(view.blocked);
    if (view.blocked) {
      expect(markup).not.toContain("<form");
      return;
    }
    expect(markup.includes('id="code-send"')).toBe(view.methods.emailCode);
    expect([...markup.matchAll(/data-provider="([^"]+)"/gu)].map((match) => match[1])).toEqual(
      view.methods.oidc,
    );
    expect(markup.includes('<input name="name"')).toBe(view.canCreateAccount);
    expect(markup.includes('data-mode="sign-up"')).toBe(
      view.canCreateAccount && !view.methods.emailCode,
    );
    expect(/You have an invite|Admin link accepted/u.test(markup)).toBe(view.inviteHeld);
  }

  const NO_METHODS = { emailCode: false, oidc: [] };
  const cases: readonly (readonly [
    label: string,
    visit: () => Promise<{ auth: ProjectAuth; cookie?: string; origin?: string }>,
    expected: SignInView,
  ])[] = [
    [
      "no admin yet, whatever is configured",
      async () => ({ auth: await open({ mail: "console", oidc: [IDP], signup: "open" }) }),
      {
        methods: { emailCode: true, oidc: ["idp"] },
        signup: "open",
        adminExists: false,
        inviteHeld: false,
        blocked: true,
        canCreateAccount: false,
      },
    ],
    [
      "no admin yet, the admin link held",
      async () => {
        const auth = await open();
        return { auth, cookie: await openAdminLink(auth, (await auth.issueAdminLink())!) };
      },
      {
        methods: NO_METHODS,
        signup: "invite",
        adminExists: false,
        inviteHeld: true,
        blocked: false,
        canCreateAccount: true,
      },
    ],
    [
      "no admin yet, an invite that is not the admin's held",
      async () => ({ auth: await open(), cookie: await plantInvite("author") }),
      {
        methods: NO_METHODS,
        signup: "invite",
        adminExists: false,
        inviteHeld: false,
        blocked: true,
        canCreateAccount: false,
      },
    ],
    [
      "mail off, invite sign-up, no invite",
      async () => ({ auth: await ownedProject() }),
      {
        methods: NO_METHODS,
        signup: "invite",
        adminExists: true,
        inviteHeld: false,
        blocked: false,
        canCreateAccount: false,
      },
    ],
    [
      "mail off, invite sign-up, an invite held",
      async () => {
        const auth = await ownedProject();
        return { auth, cookie: await plantInvite(null) };
      },
      {
        methods: NO_METHODS,
        signup: "invite",
        adminExists: true,
        inviteHeld: true,
        blocked: false,
        canCreateAccount: true,
      },
    ],
    [
      "mail off, an expired invite held",
      async () => {
        const auth = await ownedProject();
        return { auth, cookie: await plantInvite(null, Date.now() - 1000) };
      },
      {
        methods: NO_METHODS,
        signup: "invite",
        adminExists: true,
        inviteHeld: false,
        blocked: false,
        canCreateAccount: false,
      },
    ],
    [
      "mail off, open sign-up",
      async () => ({ auth: await ownedProject({ signup: "open" }) }),
      {
        methods: NO_METHODS,
        signup: "open",
        adminExists: true,
        inviteHeld: false,
        blocked: false,
        canCreateAccount: true,
      },
    ],
    [
      "mail on, invite sign-up",
      async () => ({ auth: await ownedProject({ mail: "console" }) }),
      {
        methods: { emailCode: true, oidc: [] },
        signup: "invite",
        adminExists: true,
        inviteHeld: false,
        blocked: false,
        canCreateAccount: false,
      },
    ],
    [
      "mail on, open sign-up",
      async () => ({ auth: await ownedProject({ mail: "console", signup: "open" }) }),
      {
        methods: { emailCode: true, oidc: [] },
        signup: "open",
        adminExists: true,
        inviteHeld: false,
        blocked: false,
        canCreateAccount: true,
      },
    ],
    [
      "OIDC providers from loopback",
      async () => ({ auth: await ownedProject({ oidc: [IDP, { ...IDP, id: "corp-sso" }] }) }),
      {
        methods: { emailCode: false, oidc: ["idp", "corp-sso"] },
        signup: "invite",
        adminExists: true,
        inviteHeld: false,
        blocked: false,
        canCreateAccount: false,
      },
    ],
    [
      "OIDC providers from a LAN origin, where the route would answer KST_OIDC_ORIGIN_INSECURE",
      async () => ({
        auth: await ownedProject({ oidc: [IDP], advertisedOrigin: "https://app.example" }),
        origin: "http://192.168.1.50:4173",
      }),
      {
        methods: NO_METHODS,
        signup: "invite",
        adminExists: true,
        inviteHeld: false,
        blocked: false,
        canCreateAccount: false,
      },
    ],
  ];

  it.each(cases)("%s: answers what the page renders from", async (_label, visit, expected) => {
    const { auth, cookie, origin } = await visit();
    const { view, markup } = await viewAndPage(auth, cookie, origin);
    expect(view).toEqual(expected);
    expectPageRenders(view, markup);
  });

  it("ignores ?invite=, which only the page redeems, and sets no cookie", async () => {
    const auth = await ownedProject();
    const response = await auth.handle(
      new Request(`${ORIGIN}/__karst/auth/sign-in-view?invite=not-a-token`, {
        headers: { host: "127.0.0.1:4173" },
      }),
      freshClient(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(((await response.json()) as SignInView).inviteHeld).toBe(false);
  });

  it("answers other methods with 404", async () => {
    const auth = await ownedProject();
    for (const method of ["HEAD", "POST", "PUT", "DELETE"]) {
      const response = await auth.handle(
        new Request(`${ORIGIN}/__karst/auth/sign-in-view`, {
          method,
          headers: { host: "127.0.0.1:4173", origin: ORIGIN },
        }),
        freshClient(),
      );
      expect([method, response.status]).toEqual([method, 404]);
    }
  });
});
