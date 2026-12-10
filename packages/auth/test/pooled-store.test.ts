// The browser profile's store: one database handed in (`ProjectAuthOptions.database`), its secret a
// row of it, and requests taking turns with the single-threaded request state the browser release
// selects (`request-turns-browser.ts`). `node:sqlite` stands in for the pool's connection, in the
// same two shapes `@karst/os/browser-sqlite` gives it.
import { AsyncLocalStorage as NodeAsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccountStoreRefusal,
  openProjectAuth,
  type PooledAccountDatabase,
  type ProjectAuth,
} from "../src/index.js";
import { ACCOUNT_STORE_FORMAT } from "../src/account-store.js";
import { call, PASSWORD, seedAdmin, sessionCookie, temporaryDirectory } from "./support.js";

vi.mock("../src/request-turns.js", () => import("../src/request-turns-browser.js"));

function pooled(file: string): PooledAccountDatabase {
  const database = new DatabaseSync(file);
  return {
    file,
    database,
    libraryDatabase: {
      aggregate() {
        throw new TypeError("no aggregates");
      },
      prepare(sql: string) {
        const statement = database.prepare(sql);
        return {
          reader: statement.columns().length > 0,
          all: (parameters: never[]) => statement.all(...parameters),
          run: (parameters: never[]) => statement.run(...parameters),
          iterate: (parameters: never[]) => statement.iterate(...parameters),
        };
      },
      close: () => undefined,
    },
  };
}

describe("a pooled account store", () => {
  let root: ReturnType<typeof temporaryDirectory>;
  let file: string;
  let directory: string;
  let opened: ProjectAuth[];

  const open = async () => {
    const auth = await openProjectAuth({
      stateDirectory: directory,
      database: pooled(file),
      signup: "open",
      writeTerminal: () => undefined,
    });
    opened.push(auth);
    return auth;
  };

  beforeEach(() => {
    root = temporaryDirectory();
    file = join(root.path, "accounts.sqlite");
    directory = join(root.path, ".karst", "state", "auth");
    opened = [];
  });

  afterEach(() => {
    for (const auth of opened) auth.close();
    root.remove();
  });

  it("keeps its secret in the database, so a session survives a reopen", async () => {
    const first = await open();
    await seedAdmin(first);
    const cookie = sessionCookie(
      await call(first, "/sign-up/email", {
        body: { email: "kept@example.test", password: PASSWORD, name: "kept" },
      }),
    );
    first.close();

    const second = await open();
    const read = await second.readSession(new Headers({ cookie }));
    expect(read).toMatchObject({ kind: "session", email: "kept@example.test" });
    // Nothing under the state directory: the pool holds the store whole.
    expect(existsSync(directory)).toBe(false);
  });

  it("refuses a database that has a format and no secret", async () => {
    const database = new DatabaseSync(file);
    database.exec(`PRAGMA user_version = ${ACCOUNT_STORE_FORMAT}`);
    database.close();
    const error: unknown = await open().then(
      () => new Error("the store opened"),
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(AccountStoreRefusal);
    expect((error as AccountStoreRefusal).repair.params.reason).toBe("secret-unreadable");
  });

  it("answers concurrent sign-ups one at a time, each with its own session", async () => {
    const turns = await import("../src/request-turns.js");
    expect(turns.AsyncLocalStorage).not.toBe(NodeAsyncLocalStorage);
    const auth = await open();
    await seedAdmin(auth);
    const emails = ["a", "b", "c", "d"].map((name) => `${name}@example.test`);
    const cookies = await Promise.all(
      emails.map(async (email) =>
        sessionCookie(
          await call(auth, "/sign-up/email", { body: { email, password: PASSWORD, name: email } }),
        ),
      ),
    );
    const reads = await Promise.all(
      cookies.map((cookie) => auth.readSession(new Headers({ cookie }))),
    );
    expect(reads.map((read) => (read?.kind === "session" ? read.email : read))).toEqual(emails);
  });

  it("gives a role change to the next session read", async () => {
    const auth = await open();
    await seedAdmin(auth);
    const cookie = sessionCookie(
      await call(auth, "/sign-up/email", {
        body: { email: "role@example.test", password: PASSWORD, name: "role" },
      }),
    );
    const before = await auth.readSession(new Headers({ cookie }));
    expect(before).toMatchObject({ kind: "session", platformRole: null });
    const state = await auth.accounts.read();
    if (state.kind !== "done") throw new Error(state.kind);
    const admin = state.state.accounts.find((account) => account.email === "admin@example.test")!;
    const user = state.state.accounts.find((account) => account.email === "role@example.test")!;
    expect((await auth.accounts.setRole(admin.id, user.id, "author")).kind).toBe("done");
    expect(await auth.readSession(new Headers({ cookie }))).toMatchObject({
      kind: "session",
      platformRole: "author",
    });
  });
});
