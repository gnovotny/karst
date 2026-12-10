// An admin's operations on a real store: roles, the last-admin refusal, invites from creation to
// claim, and session revocation. Their routes are in
// `packages/project-service/test/project-accounts-routes.test.ts`.
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AccountsAnswer,
  PlatformRole,
  ProjectAuth,
  ProjectAuthOptions,
  SessionsEnded,
} from "../src/index.js";
import { openProjectAuth } from "../src/index.js";
import {
  call,
  codeSignIn,
  lastConsoleCode,
  openAdminLink,
  PASSWORD,
  seedAdmin,
  seedAdminByCode,
  sessionCookie,
  storeBytes,
  storeRows,
  temporaryDirectory,
} from "./support.js";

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
    signup: "open",
    writeTerminal: () => {},
    ...overrides,
  });
  opened.push(auth);
  return auth;
}

function done(answer: AccountsAnswer) {
  if (answer.kind !== "done") throw new Error(`expected done, got ${answer.kind}`);
  return answer;
}

async function signUp(auth: ProjectAuth, email: string, cookie?: string): Promise<Response> {
  return call(auth, "/sign-up/email", {
    ...(cookie === undefined ? {} : { cookie }),
    body: { email, password: PASSWORD, name: email },
  });
}

async function account(auth: ProjectAuth, email: string) {
  const found = done(await auth.accounts.read()).state.accounts.find((row) => row.email === email);
  if (found === undefined) throw new Error(`no account ${email}`);
  return found;
}

const roleOf = async (auth: ProjectAuth, email: string) => (await account(auth, email)).role;

/** An admin and a second account at `role`, by their ids. */
async function adminAnd(auth: ProjectAuth, role: PlatformRole | null = null) {
  await seedAdmin(auth);
  expect((await signUp(auth, "other@example.test")).status).toBe(200);
  const admin = (await account(auth, "admin@example.test")).id;
  const other = (await account(auth, "other@example.test")).id;
  if (role !== null) done(await auth.accounts.setRole(admin, other, role));
  return { admin, other };
}

const cookieOf = async (auth: ProjectAuth, email: string) =>
  sessionCookie(await call(auth, "/sign-in/email", { body: { email, password: PASSWORD } }));

/** The id of an admin, for a test that needs a caller and not an account of its own. */
const anAdmin = async (auth: ProjectAuth) =>
  done(await auth.accounts.read()).state.accounts.find((row) => row.role === "admin")!.id;

/** Opens a link's path as a browser would, keeping what it answers. */
const heldInvite = (auth: ProjectAuth, link: string) => openAdminLink(auth, link);

describe("the account list", () => {
  it("names each account's role and sessions, with no credential of any kind", async () => {
    const auth = await open();
    await seedAdmin(auth);
    const signedUp = await signUp(auth, "m@example.test");
    const { state } = done(await auth.accounts.read());
    expect(state.accounts.map((row) => [row.email, row.role, row.hasLiveSessions])).toEqual([
      ["admin@example.test", "admin", false],
      ["m@example.test", null, true],
    ]);
    const plain = state.accounts[1]!;
    expect(Object.keys(plain).sort()).toEqual(
      ["createdAt", "email", "hasLiveSessions", "id", "name", "role", "roles"].sort(),
    );
    expect(plain.name).toBe("m@example.test");
    expect(Math.abs(plain.createdAt - Date.now())).toBeLessThan(60_000);
    const body = JSON.stringify(state);
    const token = decodeURIComponent(sessionCookie(signedUp).split("=")[1]!).split(".")[0]!;
    expect(body).not.toContain(token);
    expect(body).not.toContain("argon2");
  });

  it("reads a user with no admission as no role, and setting no role admits them", async () => {
    const auth = await open({ signup: "invite" });
    await seedAdmin(auth);
    const link = done(
      await auth.accounts.createInvite(await anAdmin(auth), {
        email: null,
        role: null,
        lifetimeMs: 60_000,
      }),
    ).createdInvite!.link;
    expect((await signUp(auth, "m@example.test", await heldInvite(auth, link))).status).toBe(200);
    const { id } = await account(auth, "m@example.test");
    const database = new DatabaseSync(`${stateDirectory()}/accounts.sqlite`);
    database.prepare("DELETE FROM admitted_user WHERE user_id = ?").run(id);
    database.close();
    expect((await account(auth, "m@example.test")).role).toBe(null);
    // In invite mode that user gets no session until they are admitted.
    const refused = await call(auth, "/sign-in/email", {
      body: { email: "m@example.test", password: PASSWORD },
    });
    expect(refused.status).toBe(403);
    const ended = vi.fn(async () => undefined);
    done(await auth.accounts.setRole(await anAdmin(auth), id, null, ended));
    // The role read the same before and after, so no live view has anything new to learn.
    expect(ended).not.toHaveBeenCalled();
    const admitted = await call(auth, "/sign-in/email", {
      body: { email: "m@example.test", password: PASSWORD },
    });
    expect(admitted.status).toBe(200);
  });
});

describe("setRole", () => {
  it("takes effect on the next role read, and reports every session of that user with the role", async () => {
    const auth = await open();
    const { admin, other } = await adminAnd(auth);
    const ended: [SessionsEnded, PlatformRole | null | undefined][] = [];
    const answer = done(
      await auth.accounts.setRole(
        admin,
        other,
        "author",
        async (value, newRole) => void ended.push([value, newRole]),
      ),
    );
    expect(ended).toEqual([[{ userId: other, sessions: "all" }, "author"]]);
    expect(answer.state.accounts.find((row) => row.id === other)?.role).toBe("author");
  });

  it("demoting an author leaves them signed in with no role, reporting `null`", async () => {
    const auth = await open({ signup: "invite" });
    await seedAdmin(auth);
    const admin = await anAdmin(auth);
    const link = done(
      await auth.accounts.createInvite(admin, {
        email: null,
        role: "author",
        lifetimeMs: 60_000,
      }),
    ).createdInvite!.link;
    const signedUp = await signUp(auth, "a@example.test", await heldInvite(auth, link));
    const { id } = await account(auth, "a@example.test");
    const ended: [SessionsEnded, PlatformRole | null | undefined][] = [];
    done(
      await auth.accounts.setRole(
        admin,
        id,
        null,
        async (value, newRole) => void ended.push([value, newRole]),
      ),
    );
    expect(ended).toEqual([[{ userId: id, sessions: "all" }, null]]);
    expect(await auth.readSession(new Headers({ cookie: sessionCookie(signedUp) }))).toMatchObject({
      kind: "session",
      userId: id,
      platformRole: null,
    });
    const again = await call(auth, "/sign-in/email", {
      body: { email: "a@example.test", password: PASSWORD },
    });
    expect(again.status).toBe(200);
  });

  it("reports nothing when the role is what it was, or the change was refused", async () => {
    const auth = await open();
    const { admin, other } = await adminAnd(auth, "author");
    const ended = vi.fn(async () => undefined);
    done(await auth.accounts.setRole(admin, other, "author", ended));
    expect((await auth.accounts.setRole(admin, admin, null, ended)).kind).toBe("last-admin");
    expect((await auth.accounts.setRole(admin, "nobody", null, ended)).kind).toBe("no-account");
    expect(ended).not.toHaveBeenCalled();
  });

  it("answers a known kind for an id no account has, creating no row", async () => {
    const auth = await open();
    await seedAdmin(auth);
    expect((await auth.accounts.setRole(await anAdmin(auth), "nobody", "admin")).kind).toBe(
      "no-account",
    );
    expect(storeRows(stateDirectory(), "SELECT role FROM platform_role")).toHaveLength(1);
  });

  it("keeps the answer when closing live views fails, and writes one terminal line", async () => {
    const lines: string[] = [];
    const auth = await open({ writeTerminal: (line) => void lines.push(line) });
    const { admin, other } = await adminAnd(auth);
    done(
      await auth.accounts.setRole(admin, other, "author", async () => {
        throw new Error("1 of 2 host children did not answer");
      }),
    );
    expect(await roleOf(auth, "other@example.test")).toBe("author");
    expect(lines).toEqual([
      "auth: role change: live views did not close: 1 of 2 host children did not answer",
    ]);
  });
});

describe("a caller no longer an admin", () => {
  it("answers not-admin from every write, changing and reporting nothing", async () => {
    const auth = await open();
    const { admin, other } = await adminAnd(auth, "author");
    const held = await auth.accounts.createInvite(admin, {
      email: null,
      role: null,
      lifetimeMs: 60_000,
    });
    const inviteId = done(held).createdInvite!.id;
    const ended = vi.fn(async () => undefined);
    const before = done(await auth.accounts.read()).state;
    for (const caller of [other, "nobody"]) {
      for (const answer of [
        await auth.accounts.setRole(caller, caller, "admin", ended),
        await auth.accounts.setRole(caller, admin, null, ended),
        await auth.accounts.createInvite(caller, {
          email: null,
          role: "admin",
          lifetimeMs: 60_000,
        }),
        await auth.accounts.revokeInvite(caller, inviteId),
        await auth.accounts.revokeSessions(caller, admin, ended),
      ]) {
        expect(answer.kind).toBe("not-admin");
      }
    }
    expect(done(await auth.accounts.read()).state).toEqual(before);
    expect(ended).not.toHaveBeenCalled();
  });
});

describe("the last admin", () => {
  it("refuses demoting the only admin to either lesser role, changing nothing", async () => {
    const auth = await open();
    const { admin } = await adminAnd(auth);
    for (const role of ["author", null] as const) {
      expect((await auth.accounts.setRole(admin, admin, role)).kind).toBe("last-admin");
      expect(await roleOf(auth, "admin@example.test")).toBe("admin");
    }
  });

  it("lets an admin demote themselves once another admin exists", async () => {
    const auth = await open();
    const { admin, other } = await adminAnd(auth, "admin");
    done(await auth.accounts.setRole(admin, admin, null));
    expect(await roleOf(auth, "admin@example.test")).toBe(null);
    expect((await auth.accounts.setRole(other, other, null)).kind).toBe("last-admin");
  });

  it("re-setting the only admin to admin is no change, not a refusal", async () => {
    const auth = await open();
    const { admin } = await adminAnd(auth);
    done(await auth.accounts.setRole(admin, admin, "admin"));
  });

  it("leaves one admin when two are demoted concurrently, whichever wins", async () => {
    const auth = await open();
    const { admin, other } = await adminAnd(auth, "admin");
    const answers = await Promise.all([
      auth.accounts.setRole(admin, admin, null),
      auth.accounts.setRole(other, other, "author"),
    ]);
    expect(answers.map(({ kind }) => kind).sort()).toEqual(["done", "last-admin"]);
    expect(
      storeRows(stateDirectory(), "SELECT user_id FROM platform_role WHERE role = 'admin'"),
    ).toHaveLength(1);
  });

  it("keeps one under a demotion racing a library transaction and many others", async () => {
    const auth = await open();
    await seedAdmin(auth);
    const ids = [(await account(auth, "admin@example.test")).id];
    for (const name of ["a", "b", "c"]) {
      await signUp(auth, `${name}@example.test`);
      const { id } = await account(auth, `${name}@example.test`);
      done(await auth.accounts.setRole(ids[0]!, id, "admin"));
      ids.push(id);
    }
    const [signUpAnswer, ...answers] = await Promise.all([
      signUp(auth, "racing@example.test"),
      ...ids.map((id) => auth.accounts.setRole(id, id, null)),
    ]);
    expect(signUpAnswer!.status).toBe(200);
    expect(answers.filter(({ kind }) => kind === "done")).toHaveLength(3);
    expect(answers.filter(({ kind }) => kind === "last-admin")).toHaveLength(1);
    expect(
      storeRows(stateDirectory(), "SELECT user_id FROM platform_role WHERE role = 'admin'"),
    ).toHaveLength(1);
  });
});

describe("invites an admin creates", () => {
  const create = async (
    auth: ProjectAuth,
    role: PlatformRole | null,
    { email = null, lifetimeMs = 60_000 }: { email?: string | null; lifetimeMs?: number } = {},
  ) => {
    const { createdInvite, state } = done(
      await auth.accounts.createInvite(await anAdmin(auth), { email, role, lifetimeMs }),
    );
    return { ...createdInvite!, state };
  };

  it("answers the link once, in the admin link's form, and stores only its hash", async () => {
    const auth = await open({ signup: "invite" });
    await seedAdmin(auth);
    const { id, link, state } = await create(auth, "author", { email: "A@example.test" });
    expect(link).toMatch(/^\/__karst\/sign-in\?invite=[A-Za-z0-9_-]{43}$/u);
    const token = new URL(link, "http://x").searchParams.get("invite")!;
    const row = state.invites.find((invite) => invite.id === id)!;
    expect(row).toEqual({
      id,
      email: "A@example.test",
      role: "author",
      createdAt: expect.any(Number),
      expiresAt: row.createdAt + 60_000,
      usedAt: null,
    });
    expect(JSON.stringify(state)).not.toContain(token);
    expect(JSON.stringify(done(await auth.accounts.read()))).not.toContain(link);
    expect(storeBytes(stateDirectory()).includes(token)).toBe(false);
    expect(JSON.stringify(state)).not.toMatch(/[0-9a-f]{64}/u);
  });

  it.each([null, "author", "admin"] as const)(
    "admits a new account at %s in invite mode, and is then used",
    async (role) => {
      const auth = await open({ signup: "invite" });
      await seedAdmin(auth);
      const { id, link } = await create(auth, role);
      const cookie = await heldInvite(auth, link);
      expect((await signUp(auth, "new@example.test", cookie)).status).toBe(200);
      expect(await roleOf(auth, "new@example.test")).toBe(role);
      const row = done(await auth.accounts.read()).state.invites.find((i) => i.id === id)!;
      expect(row.usedAt).toEqual(expect.any(Number));
      // Used: the same link now opens the dead-link page, and a held cookie refuses.
      const again = await signUp(auth, "second@example.test", cookie);
      expect(again.status).toBe(400);
      expect(await again.json()).toMatchObject({ code: "KST_INVITE_LINK_INVALID" });
    },
  );

  it.each([null, "author"] as const)("applies a %s invite in open mode", async (role) => {
    const auth = await open();
    await seedAdmin(auth);
    const { link } = await create(auth, role);
    const cookie = await heldInvite(auth, link);
    expect((await signUp(auth, "new@example.test", cookie)).status).toBe(200);
    expect(await roleOf(auth, "new@example.test")).toBe(role);
  });

  it("flows through a code sign-up with mail on, bound to its address", async () => {
    const lines: string[] = [];
    const auth = await open({
      signup: "invite",
      mail: "console",
      writeTerminal: (line) => void lines.push(line),
    });
    await seedAdminByCode(auth, () => lastConsoleCode(lines));
    const { link } = await create(auth, "author", { email: "invited@example.test" });
    const cookie = await heldInvite(auth, link);
    const refused = await call(auth, "/email-otp/send-verification-otp", {
      cookie,
      body: { email: "else@example.test", type: "sign-in" },
    });
    expect(refused.status).toBe(200);
    const before = lines.length;
    const signedIn = await codeSignIn(auth, "invited@example.test", () => lastConsoleCode(lines), {
      cookie,
    });
    expect(lines.length).toBeGreaterThan(before);
    expect(signedIn.status).toBe(200);
    expect(await roleOf(auth, "invited@example.test")).toBe("author");
  });

  it("refuses another address, and leaves the invite usable", async () => {
    const auth = await open({ signup: "invite" });
    await seedAdmin(auth);
    const { link } = await create(auth, null, { email: "right@example.test" });
    const cookie = await heldInvite(auth, link);
    const wrong = await signUp(auth, "wrong@example.test", cookie);
    expect(await wrong.json()).toMatchObject({ code: "KST_INVITE_LINK_INVALID" });
    expect((await signUp(auth, "RIGHT@example.test", cookie)).status).toBe(200);
  });

  it("is dead past its expiry", async () => {
    const auth = await open({ signup: "invite" });
    await seedAdmin(auth);
    const { link } = await create(auth, null, { lifetimeMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const page = await auth.handle(
      new Request(`http://127.0.0.1:4173${link}`, { headers: { host: "127.0.0.1:4173" } }),
    );
    expect(page.status).toBe(400);
  });

  it("is dead once revoked, even with its cookie held, and revoking twice is a no-op", async () => {
    const auth = await open({ signup: "invite" });
    await seedAdmin(auth);
    const { id, link } = await create(auth, "author");
    const cookie = await heldInvite(auth, link);
    const admin = await anAdmin(auth);
    const { state } = done(await auth.accounts.revokeInvite(admin, id));
    expect(state.invites.some((invite) => invite.id === id)).toBe(false);
    done(await auth.accounts.revokeInvite(admin, id));
    const refused = await signUp(auth, "new@example.test", cookie);
    expect(await refused.json()).toMatchObject({ code: "KST_INVITE_LINK_INVALID" });
  });

  it("never lowers a role: an admin claiming an invite with no role stays an admin", async () => {
    const auth = await open();
    await adminAnd(auth, "admin");
    const { link } = await create(auth, null);
    const cookie = await heldInvite(auth, link);
    const signedIn = await call(auth, "/sign-in/email", {
      cookie,
      body: { email: "other@example.test", password: PASSWORD },
    });
    expect(signedIn.status).toBe(200);
    expect(await roleOf(auth, "other@example.test")).toBe("admin");
  });

  it("survives issueAdminLink, which changes nothing once an admin exists", async () => {
    const auth = await open({ signup: "invite" });
    await seedAdmin(auth);
    const { id, link } = await create(auth, "admin");
    expect(await auth.issueAdminLink()).toBeNull();
    const row = done(await auth.accounts.read()).state.invites.find((i) => i.id === id)!;
    expect(row.usedAt).toBeNull();
    const cookie = await heldInvite(auth, link);
    expect((await signUp(auth, "second@example.test", cookie)).status).toBe(200);
    expect(await roleOf(auth, "second@example.test")).toBe("admin");
  });
});

describe("revokeSessions", () => {
  it("ends every session of that user alone, on their next read, and reports all", async () => {
    const auth = await open();
    await seedAdmin(auth);
    const ada = sessionCookie(await signUp(auth, "ada@example.test"));
    const adaAgain = sessionCookie(
      await call(auth, "/sign-in/email", {
        body: { email: "ada@example.test", password: PASSWORD },
      }),
    );
    const bob = sessionCookie(await signUp(auth, "bob@example.test"));
    const { id } = await account(auth, "ada@example.test");
    const ended: SessionsEnded[] = [];
    const { state } = done(
      await auth.accounts.revokeSessions(
        await anAdmin(auth),
        id,
        async (value) => void ended.push(value),
      ),
    );
    expect(ended).toEqual([{ userId: id, sessions: "all" }]);
    expect(state.accounts.find((row) => row.id === id)?.hasLiveSessions).toBe(false);
    for (const cookie of [ada, adaAgain]) {
      expect(await auth.readSession(new Headers({ cookie }))).toBeNull();
    }
    expect(await auth.readSession(new Headers({ cookie: bob }))).toMatchObject({
      kind: "session",
    });
  });

  it("does not count an expired row as a live session", async () => {
    const auth = await open();
    await seedAdmin(auth);
    await signUp(auth, "ada@example.test");
    const database = new DatabaseSync(`${stateDirectory()}/accounts.sqlite`);
    database.prepare("UPDATE session SET expiresAt = ?").run(new Date(0).toISOString());
    database.close();
    expect((await account(auth, "ada@example.test")).hasLiveSessions).toBe(false);
  });
});

describe("the session read", () => {
  it("states when the session expires", async () => {
    const auth = await open();
    await seedAdmin(auth);
    const cookie = sessionCookie(await signUp(auth, "ada@example.test"));
    const read = await auth.readSession(new Headers({ cookie }));
    if (read?.kind !== "session") throw new Error("expected a session");
    const row = storeRows(stateDirectory(), "SELECT expiresAt FROM session").at(-1)!;
    expect(read.expiresAt).toBe(Date.parse(row.expiresAt as string));
    expect(read.expiresAt).toBeGreaterThan(Date.now());
  });

  it("states the role and app roles in one read, so a change shows on the next read with no sign-in", async () => {
    const auth = await open({ appRoles: ["accountant", "staff"] });
    const { admin, other } = await adminAnd(auth);
    const cookie = await cookieOf(auth, "other@example.test");
    const read = () => auth.readSession(new Headers({ cookie }));
    expect(await read()).toMatchObject({ userId: other, platformRole: null, roles: [] });
    done(await auth.accounts.setAppRoles(admin, other, ["staff", "accountant"]));
    done(await auth.accounts.setRole(admin, other, "author"));
    expect(await read()).toMatchObject({
      platformRole: "author",
      roles: ["accountant", "staff"],
    });
  });

  it("a role the configuration removed is held by nobody, and comes back if it is listed again", async () => {
    const first = await open({ appRoles: ["accountant", "staff"] });
    const { admin, other } = await adminAnd(first);
    const cookie = await cookieOf(first, "other@example.test");
    done(await first.accounts.setAppRoles(admin, other, ["accountant", "staff"]));
    first.close();

    const narrowed = await open({ appRoles: ["staff"] });
    expect(await narrowed.readSession(new Headers({ cookie }))).toMatchObject({ roles: ["staff"] });
    const listed = done(await narrowed.accounts.read()).state;
    expect(listed.appRoles).toEqual(["staff"]);
    expect(listed.accounts.find((row) => row.id === other)?.roles).toEqual(["staff"]);
    narrowed.close();

    const restored = await open({ appRoles: ["accountant", "staff"] });
    expect(await restored.readSession(new Headers({ cookie }))).toMatchObject({
      roles: ["accountant", "staff"],
    });
  });
});

describe("app roles", () => {
  it("a change reports the user once, and setting the same list reports nothing", async () => {
    const auth = await open({ appRoles: ["accountant", "staff"] });
    const { admin, other } = await adminAnd(auth);
    const changed = vi.fn(async () => undefined);
    const answer = done(await auth.accounts.setAppRoles(admin, other, ["staff"], changed));
    expect(answer.state.accounts.find((row) => row.id === other)?.roles).toEqual(["staff"]);
    expect(answer.state.appRoles).toEqual(["accountant", "staff"]);
    expect(changed.mock.calls).toEqual([[other]]);
    done(await auth.accounts.setAppRoles(admin, other, ["staff"], changed));
    expect(changed).toHaveBeenCalledOnce();
    done(await auth.accounts.setAppRoles(admin, other, [], changed));
    expect(changed).toHaveBeenCalledTimes(2);
    expect(storeRows(stateDirectory(), "SELECT * FROM user_role")).toEqual([]);
  });

  it("refuses a role outside the list, an unknown account and a non-admin, changing nothing", async () => {
    const auth = await open({ appRoles: ["staff"] });
    const { admin, other } = await adminAnd(auth);
    const changed = vi.fn(async () => undefined);
    expect(await auth.accounts.setAppRoles(admin, other, ["ghost"], changed)).toEqual({
      kind: "unknown-role",
    });
    expect(await auth.accounts.setAppRoles(admin, "nobody", ["staff"], changed)).toEqual({
      kind: "no-account",
    });
    expect(await auth.accounts.setAppRoles(other, other, ["staff"], changed)).toEqual({
      kind: "not-admin",
    });
    expect(changed).not.toHaveBeenCalled();
    expect(storeRows(stateDirectory(), "SELECT * FROM user_role")).toEqual([]);
  });

  it("the store refuses a platform role's name, and a deleted account leaves no row", async () => {
    const auth = await open({ appRoles: ["staff"] });
    const { admin, other } = await adminAnd(auth);
    done(await auth.accounts.setAppRoles(admin, other, ["staff"]));
    const database = new DatabaseSync(`${stateDirectory()}/accounts.sqlite`);
    try {
      database.exec("PRAGMA foreign_keys = ON");
      expect(() =>
        database.prepare("INSERT INTO user_role VALUES (?, 'admin')").run(other),
      ).toThrow(/CHECK/);
      database.prepare(`DELETE FROM "user" WHERE id = ?`).run(other);
      expect(database.prepare("SELECT * FROM user_role").all()).toEqual([]);
    } finally {
      database.close();
    }
  });

  it("a close that fails keeps the answer and writes one terminal line", async () => {
    const lines: string[] = [];
    const auth = await open({
      appRoles: ["staff"],
      writeTerminal: (line) => void lines.push(line),
    });
    const { admin, other } = await adminAnd(auth);
    done(
      await auth.accounts.setAppRoles(admin, other, ["staff"], async () => {
        throw new Error("child gone");
      }),
    );
    expect(lines.filter((line) => line.includes("query bindings did not close"))).toHaveLength(1);
  });
});

describe("a store that cannot answer", () => {
  it("answers fault with KST_ACCOUNT_STORE_UNAVAILABLE, never a success, and reports no session ended", async () => {
    const lines: string[] = [];
    const auth = await open({ writeTerminal: (line) => void lines.push(line) });
    const { admin, other } = await adminAnd(auth);
    const ended = vi.fn(async () => undefined);
    auth.close();
    for (const answer of [
      await auth.accounts.read(),
      await auth.accounts.setRole(admin, other, "author", ended),
      await auth.accounts.createInvite(admin, { email: null, role: null, lifetimeMs: 1000 }),
      await auth.accounts.revokeInvite(admin, "id"),
      await auth.accounts.revokeSessions(admin, other, ended),
    ]) {
      if (answer.kind !== "fault") throw new Error(`expected fault, got ${answer.kind}`);
      expect(answer.response.status).toBe(503);
      expect(await answer.response.json()).toMatchObject({ code: "KST_ACCOUNT_STORE_UNAVAILABLE" });
    }
    expect(ended).not.toHaveBeenCalled();
    expect(lines.length).toBeGreaterThan(0);
  });

  it("rolls the change back with the state read that fails after it", async () => {
    const auth = await open();
    const { admin, other } = await adminAnd(auth);
    const database = new DatabaseSync(`${stateDirectory()}/accounts.sqlite`);
    const before = database.prepare("SELECT role FROM platform_role WHERE user_id = ?").get(other);
    database.close();
    const { createProjectAuth } = await import("../src/project-auth.js");
    const { openAccountStore } = await import("../src/account-store.js");
    auth.close();
    const store = openAccountStore(stateDirectory());
    const faulted = Object.freeze({
      ...store,
      listInvites: () => {
        throw new Error("the read after the write");
      },
    });
    const reopened = await createProjectAuth(faulted, {
      stateDirectory: stateDirectory(),
      signup: "open",
      writeTerminal: () => {},
    });
    opened.push(reopened);
    const ended = vi.fn(async () => undefined);
    expect((await reopened.accounts.setRole(admin, other, "author", ended)).kind).toBe("fault");
    expect(ended).not.toHaveBeenCalled();
    const after = store.database
      .prepare("SELECT role FROM platform_role WHERE user_id = ?")
      .get(other);
    expect(after).toEqual(before);
  });
});
