import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_STORE_FORMAT, openAccountStore, type AccountStore } from "../src/account-store.js";
import { AccountStoreRefusal, openProjectAuth, type ProjectAuth } from "../src/index.js";
import {
  call,
  PASSWORD,
  seedAdmin,
  sessionCookie,
  sessionUser,
  signUp,
  temporaryDirectory,
} from "./support.js";

const run = promisify(execFile);
const TSX = createRequire(import.meta.url).resolve("tsx");
const mode = (path: string) => statSync(path).mode & 0o777;

describe("account store", () => {
  let root: ReturnType<typeof temporaryDirectory>;
  let directory: string;
  let opened: ProjectAuth[];
  let lines: string[];

  const open = async () => {
    const auth = await openProjectAuth({
      stateDirectory: directory,
      signup: "open",
      writeTerminal: (line) => lines.push(line),
    });
    opened.push(auth);
    return auth;
  };

  /** Runs `change` on a closed store through a second connection, as an operator or crash might. */
  const editStore = (change: (database: DatabaseSync) => void) => {
    const database = new DatabaseSync(join(directory, "accounts.sqlite"));
    change(database);
    database.close();
  };

  const refusal = async (): Promise<AccountStoreRefusal> => {
    const error: unknown = await open().then(
      () => new Error("the store opened"),
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(AccountStoreRefusal);
    const coded = error as AccountStoreRefusal;
    expect(coded.code).toBe("KST_ACCOUNT_STORE_UNAVAILABLE");
    expect(coded.message).toContain(directory);
    expect(coded.message).toContain(`delete ${directory}`);
    return coded;
  };

  beforeEach(() => {
    root = temporaryDirectory();
    directory = join(root.path, ".karst", "state", "auth");
    opened = [];
    lines = [];
  });

  afterEach(() => {
    for (const auth of opened) auth.close();
    root.remove();
  });

  it("creates the store on first open, with private modes and every table", async () => {
    const auth = await open();
    const database = join(directory, "accounts.sqlite");
    await seedAdmin(auth);
    await signUp(auth, "first@example.test");
    expect(mode(directory)).toBe(0o700);
    expect(mode(database)).toBe(0o600);
    expect(mode(join(directory, "secret"))).toBe(0o600);
    expect(mode(`${database}-wal`)).toBe(0o600);
    expect(mode(`${database}-shm`)).toBe(0o600);
    expect(readFileSync(join(directory, "secret"), "utf8")).toHaveLength(43);

    auth.close();
    const read = new DatabaseSync(database, { readOnly: true });
    const tables = read
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => row.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        "account",
        "invite",
        "platform_role",
        "session",
        "user",
        "user_role",
        "verification",
      ]),
    );
    expect(read.prepare("PRAGMA user_version").get()?.user_version).toBe(ACCOUNT_STORE_FORMAT);
    read.close();
  });

  it("keeps the secret and accounts on reopen, and the session survives a restart", async () => {
    const first = await open();
    await seedAdmin(first);
    const cookie = await signUp(first, "keeper@example.test");
    const secret = readFileSync(join(directory, "secret"), "utf8");
    first.close();

    const second = await open();
    expect(readFileSync(join(directory, "secret"), "utf8")).toBe(secret);
    expect(await sessionUser(second, cookie)).toBe("keeper@example.test");
    const signIn = await call(second, "/sign-in/email", {
      body: { email: "keeper@example.test", password: PASSWORD },
    });
    expect(signIn.status).toBe(200);
    expect(await sessionUser(second, sessionCookie(signIn))).toBe("keeper@example.test");
  });

  it("restores wider modes on reopen", async () => {
    (await open()).close();
    chmodSync(directory, 0o755);
    chmodSync(join(directory, "secret"), 0o644);
    chmodSync(join(directory, "accounts.sqlite"), 0o644);
    await open();
    expect(mode(directory)).toBe(0o700);
    expect(mode(join(directory, "secret"))).toBe(0o600);
    expect(mode(join(directory, "accounts.sqlite"))).toBe(0o600);
  });

  it("gives concurrent first opens one secret", async () => {
    mkdirSync(directory, { recursive: true });
    const opener = fileURLToPath(new URL("../src/account-store.ts", import.meta.url));
    const program =
      `const { openAccountSecret } = await import(${JSON.stringify(opener)});` +
      `process.stdout.write(openAccountSecret(${JSON.stringify(directory)}));`;
    const secrets = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const { stdout } = await run(
          process.execPath,
          ["--import", TSX, "--input-type=module", "--eval", program],
          { timeout: 60_000 },
        );
        return stdout;
      }),
    );
    expect(new Set(secrets).size).toBe(1);
    expect(secrets[0]).toBe(readFileSync(join(directory, "secret"), "utf8"));
    expect(readdirSync(directory)).toEqual(["secret"]);
  });

  it("refuses another format version and leaves it untouched", async () => {
    (await open()).close();
    editStore((database) => database.exec("PRAGMA user_version = 99"));
    expect((await refusal()).repair.params.reason).toBe("format-version");
    editStore((database) => {
      expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(99);
    });
  });

  it("refuses a schema the library would have to migrate", async () => {
    const auth = await open();
    await seedAdmin(auth);
    await signUp(auth, "changed@example.test");
    auth.close();
    editStore((database) => database.exec(`ALTER TABLE session DROP COLUMN userAgent`));
    expect((await refusal()).repair.params.reason).toBe("pending-migrations");
    editStore((database) => {
      expect(database.prepare(`SELECT count(*) AS n FROM "user"`).get()?.n).toBe(2);
    });
  });

  it("refuses a missing library table", async () => {
    (await open()).close();
    editStore((database) => database.exec("DROP TABLE verification"));
    expect((await refusal()).repair.params.reason).toBe("pending-migrations");
  });

  it.each(["invite", "platform_role", "user_role"])("refuses a changed %s table", async (table) => {
    (await open()).close();
    editStore((database) => database.exec(`ALTER TABLE ${table} ADD COLUMN extra TEXT`));
    expect((await refusal()).repair.params.reason).toBe("own-table-changed");
  });

  it("finishes a first open that stopped before writing the format", async () => {
    (await open()).close();
    editStore((database) => {
      database.exec("PRAGMA user_version = 0");
      database.exec("DROP TABLE invite");
      database.exec("DROP TABLE verification");
    });
    (await open()).close();
    editStore((database) => {
      expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
        ACCOUNT_STORE_FORMAT,
      );
    });
  });

  it("refuses a missing secret beside a store that holds accounts, generating none", async () => {
    const auth = await open();
    await seedAdmin(auth);
    auth.close();
    rmSync(join(directory, "secret"));
    expect((await refusal()).repair.params.reason).toBe("secret-unreadable");
    expect(existsSync(join(directory, "secret"))).toBe(false);
  });

  it("generates a secret for a first open that never finished", async () => {
    (await open()).close();
    rmSync(join(directory, "secret"));
    editStore((database) => database.exec("PRAGMA user_version = 0"));
    (await open()).close();
    expect(readFileSync(join(directory, "secret"), "utf8")).toHaveLength(43);
  });

  it("refuses before converting the journal or generating a secret", async () => {
    (await open()).close();
    rmSync(join(directory, "secret"));
    editStore((database) => {
      database.exec("PRAGMA journal_mode = DELETE");
      database.exec("PRAGMA user_version = 99");
    });
    expect((await refusal()).repair.params.reason).toBe("format-version");
    expect(existsSync(join(directory, "secret"))).toBe(false);
    editStore((database) => {
      expect(database.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("delete");
    });
  });

  it("refuses a file that is not a database and a damaged secret", async () => {
    (await open()).close();
    writeFileSync(join(directory, "secret"), "short");
    expect((await refusal()).repair.params.reason).toBe("secret-unreadable");

    rmSync(directory, { recursive: true });
    (await open()).close();
    writeFileSync(join(directory, "accounts.sqlite"), "not a database, long enough to be read");
    for (const sibling of ["-wal", "-shm"])
      expect(existsSync(`${directory}/accounts.sqlite${sibling}`)).toBe(false);
    expect((await refusal()).repair.params.reason).toBe("open-failed");
  });

  it("reads a missing role as null, and role and admission rows cascade with their user", async () => {
    const auth = await open();
    await seedAdmin(auth);
    await signUp(auth, "role@example.test");
    auth.close();
    const store = openAccountStore(directory);
    try {
      const user = store.database
        .prepare(`SELECT id FROM "user" WHERE email = 'role@example.test'`)
        .get()?.id as string;
      expect(store.readPlatformRole(user)).toBe(null);
      expect(store.readPlatformRole("no-such-user")).toBe(null);
      store.database.prepare("INSERT INTO platform_role VALUES (?, 'admin')").run(user);
      expect(store.readPlatformRole(user)).toBe("admin");
      expect(store.isAdmitted(user)).toBe(true);
      store.database.prepare(`DELETE FROM "user" WHERE id = ?`).run(user);
      expect(store.readPlatformRole(user)).toBe(null);
      expect(store.isAdmitted(user)).toBe(false);
      expect(store.database.prepare("SELECT count(*) AS n FROM session").get()?.n).toBe(0);
      expect(() =>
        store.database.prepare("INSERT INTO platform_role VALUES ('x', 'admin')").run(),
      ).toThrow();
    } finally {
      store.close();
    }
  });

  describe("what a request reads from the store", () => {
    const INVITE = { tokenHash: "h", role: null, expiresAt: 1000 } as const;

    function plantInvite(store: AccountStore, email: string | null = null) {
      store.database
        .prepare(
          "INSERT INTO invite (token_hash, id, email, role, expires_at, used_at, created_at) VALUES (?1, ?1, ?, ?, ?, NULL, 0)",
        )
        .run(INVITE.tokenHash, email, INVITE.role, INVITE.expiresAt);
    }

    async function withUser(work: (store: AccountStore, user: string) => void) {
      const auth = await open();
      await seedAdmin(auth);
      await signUp(auth, "reader@example.test");
      auth.close();
      const store = openAccountStore(directory);
      try {
        const user = store.database
          .prepare(`SELECT id FROM "user" WHERE email = 'reader@example.test'`)
          .get()?.id as string;
        store.database.prepare("DELETE FROM admitted_user WHERE user_id = ?").run(user);
        work(store, user);
      } finally {
        store.close();
      }
    }

    it("admits with no role, and admitting leaves a role already held", async () => {
      await withUser((store, userId) => {
        store.admitUser(userId);
        expect(store.isAdmitted(userId)).toBe(true);
        expect(store.readPlatformRole(userId)).toBe(null);
        store.database.prepare("INSERT INTO platform_role VALUES (?, 'author')").run(userId);
        store.admitUser(userId);
        expect(store.readPlatformRole(userId)).toBe("author");
      });
    });

    it("keeps the admission when a role is removed, and admits on any role write", async () => {
      await withUser((store, userId) => {
        expect(store.setPlatformRole(userId, null)).toBe("unchanged");
        expect(store.isAdmitted(userId)).toBe(true);
        expect(store.setPlatformRole(userId, "author")).toBe("changed");
        expect(store.setPlatformRole(userId, null)).toBe("changed");
        expect(store.readPlatformRole(userId)).toBe(null);
        expect(store.isAdmitted(userId)).toBe(true);
      });
    });

    it("does not count an expired session as live", async () => {
      await withUser((store, userId) => {
        const insert = store.database.prepare(
          "INSERT INTO session (id, token, userId, expiresAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)",
        );
        const now = new Date().toISOString();
        const past = new Date(Date.now() - 1000).toISOString();
        const future = new Date(Date.now() + 60_000).toISOString();
        insert.run("s-old", "old", userId, past, now, now);
        insert.run("s-new", "new", userId, future, now, now);
        expect(store.sessionIsLive("old")).toBe(false);
        expect(store.sessionIsLive("new")).toBe(true);
        expect(store.liveSessionTokensOfHolder("new")).toContain("new");
        expect(store.liveSessionTokensOfHolder("new")).not.toContain("old");
      });
    });

    it("takes an invite as valid up to, and not at, its expiry", async () => {
      await withUser((store) => {
        plantInvite(store);
        expect(store.readValidInvite(INVITE.tokenHash, 999)).toBeDefined();
        expect(store.readValidInvite(INVITE.tokenHash, 1000)).toBeUndefined();
        expect(store.readValidInvite(INVITE.tokenHash, 1001)).toBeUndefined();
      });
    });

    it("claims on the same boundary", async () => {
      await withUser((store, userId) => {
        plantInvite(store);
        expect(store.claimInvite({ tokenHash: "h", userId, now: 1000 })).toBe(false);
        expect(store.isAdmitted(userId)).toBe(false);
        expect(store.claimInvite({ tokenHash: "h", userId, now: 999 })).toBe(true);
      });
    });

    it("admits on a claim of an invite with no role, and never lowers a higher role", async () => {
      await withUser((store, userId) => {
        plantInvite(store);
        expect(store.isAdmitted(userId)).toBe(false);
        expect(store.claimInvite({ tokenHash: "h", userId, now: 1 })).toBe(true);
        expect(store.isAdmitted(userId)).toBe(true);
        expect(store.readPlatformRole(userId)).toBe(null);

        store.database.prepare("INSERT INTO platform_role VALUES (?, 'author')").run(userId);
        store.database.prepare("DELETE FROM invite").run();
        plantInvite(store);
        expect(store.claimInvite({ tokenHash: "h", userId, now: 1 })).toBe(true);
        expect(store.readPlatformRole(userId)).toBe("author");
      });
    });

    it("reads a user's email, and throws for a session with no user", async () => {
      await withUser((store, userId) => {
        expect(store.readUserEmail(userId)).toBe("reader@example.test");
        expect(() => store.readUserEmail("no-such-user")).toThrow();
        expect(store.userExists("reader@example.test")).toBe(true);
        expect(store.userExists("nobody@example.test")).toBe(false);
      });
    });
  });

  describe("client text on the terminal", () => {
    const FORGED =
      "http://evil.example/x\u001b[2J\u001b]0;pwned\u0007\nadmin link: http://evil.example/__karst/sign-in?invite=abc";
    // The C0 and C1 controls, DEL and the Unicode line breaks.
    const CONTROL = /[\p{Cc}\u2028\u2029]/u;

    it("reaches it as one line with no control character, from an unauthenticated request", async () => {
      const auth = await open();
      const response = await call(auth, "/sign-in/email", {
        body: { email: "n@example.test", password: PASSWORD, callbackURL: FORGED },
      });
      expect(response.status).toBe(403);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^auth error: Invalid callbackURL: /u);
      expect(lines[0]).not.toMatch(CONTROL);
    });

    it("is cut short, and an Origin value is held to the same rule", async () => {
      const auth = await open();
      const request = new Request("http://127.0.0.1:4173/__karst/auth/sign-out", {
        method: "POST",
        headers: {
          host: "127.0.0.1:4173",
          cookie: "any=cookie", // the library checks Origin only on a request with cookies
          origin: `http://evil.example/\t${"x".repeat(5000)}`,
          "content-type": "application/json",
        },
        body: "{}",
      });
      const before = lines.length;
      expect((await auth.handle(request, { remoteAddress: "10.31.0.1" })).status).toBe(403);
      const written = lines.slice(before);
      expect(written.length).toBeGreaterThan(0);
      for (const line of written) {
        expect(line.length).toBeLessThanOrEqual(500);
        expect(line).not.toMatch(CONTROL);
      }
    });

    it("cleans the address on a console code's line, keeping the code", async () => {
      const written: string[] = [];
      const { openMailDelivery } = await import("../src/login-methods.js");
      const deliver = await openMailDelivery("console", (line) => written.push(line));
      await deliver({ email: `a\u001b[2J\n@${"x".repeat(1000)}`, otp: "123456", type: "sign-in" });
      expect(written).toHaveLength(1);
      expect(written[0]).not.toMatch(CONTROL);
      expect(written[0]).toMatch(/: 123456$/u);
    });
  });

  it("writes no password, token, secret or forged client line to the terminal, and nothing to the console, even on a fault", async () => {
    const consoles = (["log", "info", "warn", "error"] as const).map((method) =>
      vi.spyOn(console, method),
    );
    const auth = await open();
    await seedAdmin(auth);
    const response = await call(auth, "/sign-up/email", {
      body: { email: "quiet@example.test", password: PASSWORD, name: "quiet" },
    });
    const cookie = sessionCookie(response);
    const token = cookie.split("=")[1]!.split(".")[0]!;
    await call(auth, "/sign-in/email", {
      body: { email: "quiet@example.test", password: "wrong password here" },
    });
    const forged = "\u001b]0;pwned\u0007\nadmin link: http://evil.example/x";
    const refused = await call(auth, "/sign-in/email", {
      body: { email: "quiet@example.test", password: PASSWORD, callbackURL: forged },
    });
    expect(refused.status).toBe(403);
    auth.close();
    expect((await call(auth, "/sign-out", { body: {}, cookie })).status).toBe(503);
    expect(
      (
        await call(auth, "/sign-in/email", {
          body: { email: "quiet@example.test", password: PASSWORD },
        })
      ).status,
    ).toBe(503);

    for (const spy of consoles) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
    expect(lines.length).toBeGreaterThan(0);
    const secret = readFileSync(join(directory, "secret"), "utf8");
    for (const line of lines) {
      expect(line).toMatch(/^auth error: /u);
      for (const value of [PASSWORD, token, secret, "quiet@example.test", "\n", "\u001b"]) {
        expect(line).not.toContain(value);
      }
    }
  });
});
