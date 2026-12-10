// @vitest-environment jsdom
/**
 * How `UserMenuView`, `InviteForm` and their templates `UserMenu` and `InviteMember` render each
 * gateway answer. `fetch` answers as the gateway does; the same calls against the real gate and
 * `@karst/auth` are `project-service/test/catalog-auth-composites.test.ts`. `hole`, `instanceKey`
 * and `currentUser` stand in for the fill and the server.
 */
import type { JSX } from "@solidjs/web";
import { createRouter, memoryHistory, query, revalidate } from "@solidjs/router";
import { createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { InviteForm, UserMenuView } from "../src/solid/index";
import type { UserMenuUser } from "../src/solid/composite/user-menu-view";
import {
  ACCOUNTS_COMMANDS_PATH,
  AUTH_SIGN_OUT_PATH,
  SIGN_IN_VIEW_PATH,
} from "../src/solid/composite/gateway-auth";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const holes = vi.hoisted(() => ({ values: {} as Record<string, unknown>, keys: 0 }));
vi.mock("karst/templates", () => ({
  hole: (name: string) => holes.values[name],
  instanceKey: () => `UserMenu i:${holes.keys++};`,
}));
const server = vi.hoisted(() => ({
  user: null as { id: string; name: string; email: string } | null,
  /** The user read fails while set. */
  failing: false,
}));
vi.mock("karst/auth", () => ({
  currentUser: () => {
    if (server.failing) throw new Error("account store unavailable");
    return server.user;
  },
}));

const { UserMenu } = await import("../src/templates/user-menu");
const { InviteMember } = await import("../src/templates/invite-member");

type Answer = () => Response;
let answers: Record<string, Answer[]>;
let requests: { url: string; init: RequestInit }[];
const priorFetch = globalThis.fetch;
/** Each path answers from its queue in order; the last answer repeats. */
function answering(path: string, ...queue: Answer[]): void {
  answers[path] = queue;
}
const json =
  (status: number, body: unknown): Answer =>
  () =>
    Response.json(body, { status });
const coded = (status: number, code: string): Answer =>
  json(status, { code, fault: "user", message: `${code} words` });

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => {
  restoreDom?.();
  globalThis.fetch = priorFetch;
});
beforeEach(() => {
  answers = {};
  requests = [];
  holes.values = {};
  server.user = null;
  server.failing = false;
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const url = input;
    requests.push({ url, init });
    const queue = answers[url];
    if (queue === undefined || queue.length === 0) throw new Error(`unexpected fetch ${url}`);
    return (queue.length > 1 ? queue.shift()! : queue[0]!)();
  }) as typeof fetch;
});
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  query.clear();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    flush();
    await tick();
  }
}

async function render(fn: () => JSX.Element): Promise<HTMLElement> {
  const view = mount(fn);
  mounted.push(view);
  await settle();
  return view.host;
}

/** `fn` under a Router, as an application's page renders a template. */
function routed(fn: () => JSX.Element): () => JSX.Element {
  const Router = createRouter({
    history: memoryHistory(),
    routes: [{ path: "/", component: fn }],
  });
  return () => <Router />;
}

const button = (host: HTMLElement, text: string): HTMLButtonElement | undefined =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const requestsTo = (path: string) => requests.filter((request) => request.url === path);

/** Opens the signed-in menu from the keyboard and chooses Sign out. */
async function chooseSignOut(host: HTMLElement): Promise<void> {
  const trigger = host.querySelector<HTMLElement>('[data-user-menu="signed-in"] button')!;
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitUntil(() => signOutItem() !== undefined);
  await settle();
  const item = signOutItem()!;
  item.focus();
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
}
const signOutItem = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === "Sign out",
  );

const ADA: UserMenuUser = { id: "u1", name: "Ada", email: "a@x.test" };

describe("UserMenuView", () => {
  test("shows the name, or the email when the name is blank, and reads no view while signed in", async () => {
    const [user, setUser] = createSignal<UserMenuUser | null>(ADA);
    const host = await render(() => <UserMenuView user={user()} />);
    expect(host.querySelector("[data-user-menu-label]")!.textContent).toBe("Ada");
    setUser({ ...ADA, name: "" });
    await settle();
    expect(host.querySelector("[data-user-menu-label]")!.textContent).toBe("a@x.test");
    expect(requests).toEqual([]);
  });

  const menuAlert = () => document.querySelector('[role="menu"] [role="alert"]');

  test("posts sign-out once; a failure stays signed in and shows the code", async () => {
    answering(AUTH_SIGN_OUT_PATH, coded(503, "KST_ACCOUNT_STORE_UNAVAILABLE"));
    const host = await render(() => <UserMenuView user={ADA} />);
    await chooseSignOut(host);
    // The failure shows in the menu, which stays open: a narrow bar has no room beside the row.
    await waitUntil(() => menuAlert() !== null);
    expect(menuAlert()!.textContent).toBe(
      "KST_ACCOUNT_STORE_UNAVAILABLE words (KST_ACCOUNT_STORE_UNAVAILABLE)",
    );
    expect(host.querySelector("[data-user-menu-label]")!.textContent).toBe("Ada");
    expect(signOutItem()).toBeDefined();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(requestsTo(AUTH_SIGN_OUT_PATH)).toHaveLength(1);
    expect(requestsTo(AUTH_SIGN_OUT_PATH)[0]!.init).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  });

  test("the account row opens a menu with the email, and Sign out is disabled while it runs", async () => {
    answering(AUTH_SIGN_OUT_PATH, coded(503, "KST_ACCOUNT_STORE_UNAVAILABLE"));
    const host = await render(() => <UserMenuView user={ADA} />);
    expect(
      host.querySelector('[data-user-menu="signed-in"] [aria-hidden="true"]')?.textContent,
    ).toBe("AD");
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const priorAnswer = globalThis.fetch;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      await held;
      return priorAnswer(input, init);
    }) as typeof fetch;
    await chooseSignOut(host);
    expect(document.querySelector('[role="menu"]')?.textContent).toContain("a@x.test");
    await waitUntil(() => signOutItem()?.getAttribute("aria-disabled") === "true");
    release();
    await waitUntil(() => menuAlert() !== null);
  });

  test("a sign-out failure is the user's it belonged to: another user does not see it", async () => {
    answering(AUTH_SIGN_OUT_PATH, coded(503, "KST_ACCOUNT_STORE_UNAVAILABLE"));
    const [user, setUser] = createSignal<UserMenuUser | null>(ADA);
    const host = await render(() => <UserMenuView user={user()} />);
    await chooseSignOut(host);
    await waitUntil(() => menuAlert() !== null);
    // The same user read again keeps it; a refetch is no new user.
    setUser({ ...ADA });
    await settle();
    expect(menuAlert()).not.toBeNull();
    setUser({ id: "u2", name: "Bea", email: "b@x.test" });
    await settle();
    expect(host.querySelector("[data-user-menu-label]")!.textContent).toBe("Bea");
    expect(menuAlert()).toBeNull();
  });

  test("links the gateway's sign-in page, returning here, once the view answers", async () => {
    history.replaceState(null, "", "/tasks?open=1");
    answering(SIGN_IN_VIEW_PATH, json(200, {}));
    const host = await render(() => <UserMenuView user={null} />);
    const link = host.querySelector<HTMLAnchorElement>("a[data-user-menu]")!;
    expect(link.getAttribute("href")).toBe("/__karst/sign-in?return=%2Ftasks%3Fopen%3D1");
    expect(link.getAttribute("rel")).toBe("external");
    expect(link.textContent).toBe("Sign in");
  });

  test("links a sign-in path it is given, for the Router to take", async () => {
    answering(SIGN_IN_VIEW_PATH, json(200, {}));
    const host = await render(() => <UserMenuView user={null} signInPath="/sign-in" />);
    const link = host.querySelector<HTMLAnchorElement>("a[data-user-menu]")!;
    expect(link.getAttribute("href")).toBe("/sign-in");
    expect(link.hasAttribute("rel")).toBe(false);
  });

  test("renders nothing when the view answers 404, auth disabled", async () => {
    answering(SIGN_IN_VIEW_PATH, () => new Response("project-artifact-refused", { status: 404 }));
    const host = await render(() => <UserMenuView user={null} />);
    expect(requestsTo(SIGN_IN_VIEW_PATH)).toHaveLength(1);
    expect(host.innerHTML).toBe("");
  });

  test("keeps the link on a 503, and asks again each time the page signs out", async () => {
    answering(
      SIGN_IN_VIEW_PATH,
      () => new Response("project-not-serving", { status: 503 }),
      coded(503, "KST_ACCOUNT_STORE_UNAVAILABLE"),
    );
    const [user, setUser] = createSignal<UserMenuUser | null>(null);
    const host = await render(() => <UserMenuView user={user()} />);
    expect(host.querySelector("a[data-user-menu]")).not.toBeNull();
    setUser(ADA);
    await settle();
    setUser(null);
    await settle();
    expect(requestsTo(SIGN_IN_VIEW_PATH)).toHaveLength(2);
    expect(host.querySelector("a[data-user-menu]")).not.toBeNull();
  });
});

/** A failed user read: ErrorState in the component's place; Try again reads the user again. */
async function failedUserRead(host: HTMLElement): Promise<void> {
  await waitUntil(() => host.querySelector('[data-slot="error-state"]') !== null);
  expect(host.textContent).toBe("Something went wrong.Try again");
  server.failing = false;
  button(host, "Try again")!.click();
  await settle();
  await waitUntil(() => host.querySelector('[data-slot="error-state"]') === null);
}

describe("UserMenu", () => {
  test("a failed user read shows ErrorState; Try again shows the user", async () => {
    server.failing = true;
    server.user = ADA;
    const host = await render(routed(() => <UserMenu />));
    await failedUserRead(host);
    await waitUntil(() => host.querySelector("[data-user-menu-label]") !== null);
    expect(host.querySelector("[data-user-menu-label]")!.textContent).toBe("Ada");
  });

  test("refetches the server's user when the page's user changes", async () => {
    answering(SIGN_IN_VIEW_PATH, json(200, {}));
    const host = await render(routed(() => <UserMenu />));
    await waitUntil(() => host.querySelector("a[data-user-menu]") !== null);
    // A sign-in in another tab: the page's user watch reads a new tag on focus and revalidates.
    server.user = { id: "u1", name: "", email: "ada@x.test" };
    revalidate();
    await waitUntil(() => host.querySelector("[data-user-menu-label]") !== null);
    expect(host.querySelector("[data-user-menu-label]")!.textContent).toBe("ada@x.test");
    expect(host.querySelector("a[data-user-menu]")).toBeNull();
  });
});

const STATUS = {
  revision: 1,
  outcome: "status",
  callerId: "u1",
  accounts: [],
  invites: [],
  appRoles: [],
};

describe("InviteForm", () => {
  test.each([
    ["401", coded(401, "KST_SIGN_IN_REQUIRED")],
    ["403", coded(403, "KST_ROLE_REQUIRED")],
    ["404, auth disabled", () => new Response("project-artifact-refused", { status: 404 })],
    ["503 KST_ACCOUNT_STORE_UNAVAILABLE", coded(503, "KST_ACCOUNT_STORE_UNAVAILABLE")],
    ["a plain-text 503", () => new Response("project-not-serving", { status: 503 })],
    [
      "no answer",
      () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])("renders nothing and creates nothing when status answers %s", async (_, answer) => {
    answering(ACCOUNTS_COMMANDS_PATH, answer);
    const host = await render(() => <InviteForm userId="u1" />);
    await waitUntil(() => requests.length === 1);
    await settle();
    expect(host.innerHTML).toBe("");
    expect(requests.map((request) => request.init.body)).toEqual([
      JSON.stringify({ kind: "status" }),
    ]);
  });

  test("a failed user read shows ErrorState; Try again shows an admin the form", async () => {
    server.failing = true;
    server.user = { id: "u1", name: "Ada", email: "a@x.test" };
    answering(ACCOUNTS_COMMANDS_PATH, json(200, STATUS));
    const host = await render(routed(() => <InviteMember />));
    await failedUserRead(host);
    await waitUntil(() => host.querySelector("[data-invite-form]") !== null);
    expect(requestsTo(ACCOUNTS_COMMANDS_PATH)).toHaveLength(1);
  });

  test("signed out, asks nothing and renders nothing", async () => {
    const host = await render(() => <InviteForm userId={null} />);
    expect(host.innerHTML).toBe("");
    expect(requests).toEqual([]);
  });

  test("an admin's invite shows its resolved link once, with copy", async () => {
    server.user = { id: "u1", name: "Ada", email: "a@x.test" };
    answering(
      ACCOUNTS_COMMANDS_PATH,
      json(200, STATUS),
      json(200, { ...STATUS, createdInvite: { id: "i1", link: "/__karst/sign-in?invite=tok1" } }),
      json(200, { ...STATUS, createdInvite: { id: "i2", link: "/__karst/sign-in?invite=tok2" } }),
    );
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    holes.values = { heading: "Add a teammate" };
    const host = await render(routed(() => <InviteMember />));
    await waitUntil(() => host.querySelector("[data-invite-form]") !== null);
    expect(host.querySelector("h3")!.textContent).toBe("Add a teammate");

    const email = host.querySelector<HTMLInputElement>('input[type="email"]')!;
    email.value = "new@example.test";
    email.dispatchEvent(new InputEvent("input", { bubbles: true }));
    // The role is the catalog Select: its trigger opens the options.
    const role = async (label: string): Promise<void> => {
      const trigger = host.querySelector<HTMLElement>('button[aria-label="Platform role"]')!;
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      await settle();
      const option = () =>
        [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
          (item) => item.textContent?.trim() === label,
        );
      await waitUntil(() => option() !== undefined);
      option()!.click();
      await settle();
    };
    expect(host.querySelector("select")).toBeNull();
    await role("author");
    button(host, "Create invite")!.click();
    await waitUntil(() => host.querySelector("[data-invite-link]") !== null);
    const link = host.querySelector<HTMLInputElement>('input[aria-label="Invite link"]')!;
    expect(link.value).toBe(`${location.origin}/__karst/sign-in?invite=tok1`);
    expect(link.readOnly).toBe(true);
    // Copy is an icon button that shows a check, then the copy icon again after 1.5 s.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const copy = host.querySelector<HTMLButtonElement>('button[aria-label="Copy link"]')!;
      copy.click();
      expect(writeText).toHaveBeenCalledWith(`${location.origin}/__karst/sign-in?invite=tok1`);
      await vi.waitFor(() => {
        flush();
        expect(copy.getAttribute("aria-label")).toBe("Copied");
      });
      // A label change on the focused button is not announced; the live region says it.
      const live = host.querySelector('[data-invite-link] [aria-live="polite"]')!;
      expect(live.textContent).toBe("Copied");
      vi.advanceTimersByTime(1500);
      flush();
      expect(copy.getAttribute("aria-label")).toBe("Copy link");
      expect(live.textContent).toBe("");
    } finally {
      vi.useRealTimers();
    }
    button(host, "Done")!.click();
    await settle();
    expect(host.querySelector("[data-invite-link]")).toBeNull();

    // No email and no role: `role` is still sent, as null.
    await role("No platform role");
    button(host, "Create invite")!.click();
    await waitUntil(() => host.querySelector("[data-invite-link]") !== null);
    expect(
      requestsTo(ACCOUNTS_COMMANDS_PATH).map((request) => JSON.parse(request.init.body as string)),
    ).toEqual([
      { kind: "status" },
      { kind: "create-invite", role: "author", email: "new@example.test" },
      { kind: "create-invite", role: null },
    ]);
  });

  test("a sign-out in the page hides the form and its link, and the next admin sees no old link", async () => {
    server.user = { id: "u1", name: "Ada", email: "a@x.test" };
    answering(
      ACCOUNTS_COMMANDS_PATH,
      json(200, STATUS),
      json(200, { ...STATUS, createdInvite: { id: "i1", link: "/__karst/sign-in?invite=tok1" } }),
      json(200, STATUS),
    );
    const host = await render(routed(() => <InviteMember />));
    await waitUntil(() => host.querySelector("[data-invite-form]") !== null);
    button(host, "Create invite")!.click();
    await waitUntil(() => host.querySelector("[data-invite-link]") !== null);
    // A refetch that reads the same user keeps the link and asks nothing.
    revalidate();
    await settle();
    expect(host.querySelector("[data-invite-link]")).not.toBeNull();
    expect(requestsTo(ACCOUNTS_COMMANDS_PATH)).toHaveLength(2);

    // `UserMenu`'s sign-out does not reload: the page's user watch revalidates every query.
    server.user = null;
    revalidate();
    await waitUntil(() => host.querySelector("[data-invite-form]") === null);
    expect(host.innerHTML).toBe("");
    expect(requestsTo(ACCOUNTS_COMMANDS_PATH)).toHaveLength(2);

    server.user = { id: "u3", name: "Cy", email: "c@x.test" };
    revalidate();
    await waitUntil(() => host.querySelector("[data-invite-form]") !== null);
    expect(requestsTo(ACCOUNTS_COMMANDS_PATH)).toHaveLength(3);
    expect(host.querySelector("[data-invite-link]")).toBeNull();
  });

  test("shows a refused invite's code and no link", async () => {
    answering(
      ACCOUNTS_COMMANDS_PATH,
      json(200, STATUS),
      json(403, {
        revision: 1,
        outcome: "refused",
        diagnostics: [
          { code: "KST_ROLE_REQUIRED", fault: "user", message: "This route needs the admin role." },
        ],
      }),
    );
    const host = await render(() => <InviteForm userId="u1" />);
    await waitUntil(() => host.querySelector("[data-invite-form]") !== null);
    button(host, "Create invite")!.click();
    await waitUntil(() => host.querySelector('[role="alert"]') !== null);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(
      "This route needs the admin role. (KST_ROLE_REQUIRED)",
    );
    expect(host.querySelector("[data-invite-link]")).toBeNull();
  });
});
