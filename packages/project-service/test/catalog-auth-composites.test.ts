// The calls the catalog's `UserMenuView` and `InviteForm` make (`catalog/src/solid/composite/
// auth-client.ts`), against the real gate, accounts route and `@karst/auth`, in process: each call
// goes to the gateway's `handle` as a same-origin browser request with a cookie jar. The catalog
// copies the gateway's facts into `gateway-auth.ts` (it can import neither `@karst/auth` nor
// `@karst/helm`); the shared table test here keeps every copy equal to its owner. How the components
// render each answer is `catalog/test/auth-composites.test.tsx` and `catalog/test/sign-in-form.test.tsx`.
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProjectAuth, type ProjectAuth, type ProjectAuthOptions } from "@karst/auth";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import {
  PROJECT_USER_TAG_HEADER,
  PROJECT_USER_TAG_PATH,
} from "@karst/browser-shell/project-bootstrap-protocol";
import { ACCOUNTS_COMMANDS_PATH, AUTH_SIGN_OUT_PATH } from "@karst/helm/accounts-protocol";
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from "vitest";

import { AUTH_BASE_PATH } from "../../auth/src/auth-routes.js";
import { ACCOUNT_NAME_MAX_LENGTH, STORE_UNAVAILABLE_MESSAGE } from "../../auth/src/diagnostics.js";
import {
  BLANK_NAME_HINT,
  inviteHeldNotice,
  SIGN_IN_MESSAGES,
  SIGN_IN_NO_ADMIN_MESSAGE,
  SIGN_IN_NO_SESSION_MESSAGE,
  SIGN_IN_PATH,
  SIGN_IN_UNREACHABLE_MESSAGE,
  SIGN_IN_VIEW_PATH,
  type SignInView,
  validReturnPath,
} from "../../auth/src/sign-in-page.js";
import * as catalogCopies from "../../catalog/src/solid/composite/gateway-auth.js";
import {
  authDisabled,
  canInvite,
  createInvite,
  signOut,
  type AuthFetch,
} from "../../catalog/src/solid/composite/auth-client.js";

import { createAuthoringEvents } from "../src/authoring-events.js";
import { classifyRoute, projectAccountsRoute, routeRefusal } from "../src/project-route-gate.js";

const ORIGIN = "http://127.0.0.1:4311";
const PASSWORD = "a long password";
const enc = new TextEncoder();
const shell = new ProjectShellAssets({
  javascript: enc.encode("globalThis.__projectShell=true;"),
  stylesheet: enc.encode("[inert]{cursor:progress}"),
  uiStylesheet: enc.encode("[data-helm]{display:block}"),
  graphJavascript: enc.encode("export class Graph {}"),
  highlighterJavascript: enc.encode("export async function highlightCode(){return ''}"),
  sansFontLatin: new Uint8Array([1]),
  sansFontLatinExt: new Uint8Array([2]),
  programRuntimeJavascript: enc.encode("export async function mountProgramClient(){}"),
});

// The library's limiter is one module-level map, so no two requests in this file share an address.
let nextAddress = 0;
const socket = () => {
  nextAddress += 1;
  return {
    remoteAddress: `10.63.${String(Math.floor(nextAddress / 250))}.${String((nextAddress % 250) + 1)}`,
  };
};

/** A gateway with no application served; with `auth` undefined, auth is disabled. */
function gatewayFor(auth: ProjectAuth | undefined) {
  return createAuthoringGateway({
    events: createAuthoringEvents(() => undefined),
    browserOrigin: `${ORIGIN}/`,
    application: {
      forward: async () => new Response("application-unavailable", { status: 503 }),
      closeQueryBindings: async () => undefined,
    },
    shell,
    mintClientId: () => `pbc1_${"0".repeat(32)}`,
    helm: {} as never,
    configuration: () => undefined,
    ...(auth === undefined
      ? {}
      : {
          auth: {
            ...auth,
            mintUserAssertion: () => "minted",
            routeGate: { classifyRoute, routeRefusal },
            accountsRoute: projectAccountsRoute(auth.accounts),
          },
        }),
  });
}

/** One browser: its cookies, and the page's `fetch` as the components call it, same-origin. */
function browser(gateway: ReturnType<typeof gatewayFor>) {
  const cookies = new Map<string, string>();
  const fetch: AuthFetch = async (url, init) => {
    const headers = new Headers(init.headers);
    headers.set("host", new URL(ORIGIN).host);
    if ((init.method ?? "GET") !== "GET") headers.set("origin", ORIGIN);
    if (cookies.size > 0)
      headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    const response = await gateway.handle(
      new Request(new URL(url, ORIGIN), { ...init, headers }),
      socket(),
    );
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";", 1)[0]!;
      const at = pair.indexOf("=");
      if (pair.slice(at + 1) === "") cookies.delete(pair.slice(0, at));
      else cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  };
  const post = (path: string, body: unknown) =>
    fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return {
    fetch,
    cookie: () => [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
    /** Opens an invite or admin link, then creates the account it admits. */
    async redeem(link: string, email: string): Promise<void> {
      const opened = await fetch(new URL(link, ORIGIN).pathname + new URL(link, ORIGIN).search, {
        method: "GET",
        redirect: "manual",
      });
      expect(opened.status).toBe(303);
      const created = await post("/__karst/auth/sign-up/email", {
        email,
        password: PASSWORD,
        name: "",
      });
      expect(created.status).toBe(200);
    },
    async userTag(): Promise<string | null> {
      return (await fetch(PROJECT_USER_TAG_PATH, { method: "GET" })).headers.get(
        PROJECT_USER_TAG_HEADER,
      );
    },
  };
}

describe("the catalog's copies of the gateway's facts", () => {
  it("equal their owners", () => {
    // Every value `gateway-auth.ts` exports is listed, so a new copy fails here until it is.
    const { inviteHeldNotice: noticeCopy, validReturnPath: _, ...values } = catalogCopies;
    expect(values).toEqual({
      SIGN_IN_PATH,
      SIGN_IN_VIEW_PATH,
      AUTH_SIGN_OUT_PATH,
      ACCOUNTS_COMMANDS_PATH,
      AUTH_BASE_PATH,
      ACCOUNT_NAME_MAX_LENGTH,
      STORE_UNAVAILABLE_MESSAGE,
      SIGN_IN_MESSAGES,
      SIGN_IN_NO_ADMIN_MESSAGE,
      BLANK_NAME_HINT,
      SIGN_IN_UNREACHABLE_MESSAGE,
      SIGN_IN_NO_SESSION_MESSAGE,
    });
    for (const adminExists of [false, true]) {
      for (const emailCode of [false, true]) {
        const view = { adminExists, methods: { emailCode, oidc: [] } };
        expect(noticeCopy(view)).toBe(inviteHeldNotice(view));
      }
    }
    expectTypeOf<catalogCopies.SignInView>().toEqualTypeOf<SignInView>();
  });

  const returns: readonly string[] = [
    "/",
    "/app",
    "/app?x=1&y=2#frag",
    "/app?to=a%2Fb",
    "/%09/not-a-tab",
    "/__karst/helm",
    "/<script>",
    "/<!--",
    "//evil.example",
    "//evil.example/x",
    "/\\evil.example",
    "\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "/\r/evil.example",
    "\t/ok",
    " /ok",
    "/a b",
    "/a\u0000b",
    "/a\u007fb",
    "/a\u0085b",
    "/a b",
    "/a/b%2Fc",
    "/%5c/evil.example",
    "/.//evil.example",
    "/x/..//evil.example",
    "javascript:alert(1)",
    "https://evil.example/",
    `${ORIGIN}/ok`,
    "evil.example",
    "app",
    "",
  ];

  it.each(returns)("validReturnPath agrees on %j", (value) => {
    const url = new URL(`${ORIGIN}/__karst/sign-in`);
    url.searchParams.set("return", value);
    expect(catalogCopies.validReturnPath(url)).toBe(validReturnPath(url));
  });

  it("validReturnPath agrees on an absent return", () => {
    const url = new URL(`${ORIGIN}/__karst/sign-in`);
    expect(catalogCopies.validReturnPath(url)).toBe(validReturnPath(url));
  });
});

describe("with auth enabled", () => {
  let directory: string;
  let auth: ProjectAuth;
  let gateway: ReturnType<typeof gatewayFor>;
  let admin: ReturnType<typeof browser>;
  let author: ReturnType<typeof browser>;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "karst-catalog-auth-"));
    auth = await openProjectAuth({
      stateDirectory: join(directory, "auth"),
      signup: "invite",
      writeTerminal: () => undefined,
    });
    gateway = gatewayFor(auth);
    admin = browser(gateway);
    await admin.redeem((await auth.issueAdminLink())!, "admin@example.test");
    const invited = await createInvite(admin.fetch, ORIGIN, { role: "author" });
    if (invited.kind !== "created") throw new Error(invited.message);
    author = browser(gateway);
    await author.redeem(invited.link, "author@example.test");
  });
  afterAll(async () => {
    auth.close();
    await rm(directory, { recursive: true, force: true });
  });

  const invites = async () => {
    const read = await auth.accounts.read();
    if (read.kind !== "done") throw new Error(read.kind);
    return read.state;
  };

  it("lets an admin invite by email with no role, and the link signs a new account in", async () => {
    expect(await canInvite(admin.fetch)).toBe(true);
    const created = await createInvite(admin.fetch, ORIGIN, {
      email: "new@example.test",
      role: null,
    });
    expect(created).toMatchObject({ kind: "created" });
    const link = (created as { link: string }).link;
    expect(link.startsWith(`${ORIGIN}${SIGN_IN_PATH}?invite=`)).toBe(true);
    const visitor = browser(gateway);
    await visitor.redeem(link, "new@example.test");
    expect(await visitor.userTag()).not.toBe("signed-out");
    const state = await invites();
    expect(state.accounts.find((row) => row.email === "new@example.test")?.role).toBeNull();
    expect(state.invites.find((row) => row.email === "new@example.test")?.usedAt).not.toBeNull();
  });

  it("gives no reach to a signed-out visitor or an author, and an author's invite creates nothing", async () => {
    expect(await canInvite(browser(gateway).fetch)).toBe(false);
    expect(await canInvite(author.fetch)).toBe(false);
    const before = (await invites()).invites.length;
    const refused = await createInvite(author.fetch, ORIGIN, {
      email: "x@example.test",
      role: null,
    });
    expect(refused).toMatchObject({
      kind: "failed",
      message: expect.stringMatching(/ \(KST_ROLE_REQUIRED\)$/u),
    });
    expect((await invites()).invites).toHaveLength(before);
  });

  it("says the invite may not exist when creating it gets no answer", async () => {
    const down = () => Promise.reject(new TypeError("Failed to fetch"));
    expect(await createInvite(down, ORIGIN, { role: null })).toEqual({
      kind: "failed",
      message: "The invite may not have been created: Failed to fetch",
    });
  });

  it("reads auth as enabled for a signed-out page, and signs out with one 200", async () => {
    expect(await authDisabled(browser(gateway).fetch)).toBe(false);
    const member = browser(gateway);
    const invited = await createInvite(admin.fetch, ORIGIN, { role: null });
    await member.redeem((invited as { link: string }).link, "leaver@example.test");
    expect(await member.userTag()).not.toBe("signed-out");
    expect(await signOut(member.fetch)).toEqual({ kind: "signed-out" });
    expect(await member.userTag()).toBe("signed-out");
  });

  it("says the session may still be valid when a sign-out gets no answer", async () => {
    expect(await signOut(() => Promise.reject(new TypeError("Failed to fetch")))).toEqual({
      kind: "failed",
      message: "You may still be signed in: Failed to fetch",
    });
  });
});

describe("with the account store failing", () => {
  // Its own store: closing it ends the stack for every later case.
  it("leaves the session valid and answers the code on a failed sign-out", async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-catalog-auth-fault-"));
    const options: ProjectAuthOptions = {
      stateDirectory: join(directory, "auth"),
      signup: "invite",
      writeTerminal: () => undefined,
    };
    const auth = await openProjectAuth(options);
    try {
      const page = browser(gatewayFor(auth));
      await page.redeem((await auth.issueAdminLink())!, "admin@example.test");
      auth.close();
      const result = await signOut(page.fetch);
      expect(result).toMatchObject({
        kind: "failed",
        message: expect.stringMatching(/ \(KST_ACCOUNT_STORE_UNAVAILABLE\)$/u),
      });
      const recovered = await openProjectAuth(options);
      try {
        const read = await recovered.readSession(new Headers({ cookie: page.cookie() }));
        expect(read).toMatchObject({ kind: "session", email: "admin@example.test" });
      } finally {
        recovered.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("with auth disabled and no application served", () => {
  // A 503 here says nothing about auth: the menu keeps its link. With an application served the
  // same paths answer 404 (`project-browser-service.test.ts`), the one answer that means disabled.
  it("does not read the plain-text 503 as auth disabled", async () => {
    const page = browser(gatewayFor(undefined));
    const view = await page.fetch(SIGN_IN_VIEW_PATH, { method: "GET" });
    expect([view.status, await view.text()]).toEqual([503, expect.any(String)]);
    expect(await authDisabled(page.fetch)).toBe(false);
  });
});
