// `.karst/state/auth/`: the accounts database and the instance secret beside it.
import {
  chmodSync,
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { AccountStoreRefusal } from "./diagnostics.js";

/**
 * The store's format, in `PRAGMA user_version`. Bump it whenever a table or the library's schema
 * changes. An older store is refused with its recovery, never migrated (ruling 39).
 */
export const ACCOUNT_STORE_FORMAT = 4;

const DATABASE_FILE = "accounts.sqlite";
const SECRET_FILE = "secret";
const SECRET_BYTES = 32;
/** The base64url length of `SECRET_BYTES`. */
const SECRET_LENGTH = 43;
const BUSY_TIMEOUT_MS = 5000;

/** An account holds at most one, and a read of an account with no `platform_role` row answers `null`. */
export type PlatformRole = "author" | "admin";

const ROLE_RANK: Readonly<Record<PlatformRole, number>> = { author: 1, admin: 2 };

/** An `invite` row that can still be used. `email`, when set, binds it to one address. */
export interface ValidInvite {
  readonly email: string | null;
  readonly role: PlatformRole | null;
}

export interface InviteClaim {
  readonly tokenHash: string;
  readonly userId: string;
  readonly now: number;
}

/** One account as an admin sees it: no password, no session token. */
export interface AccountSummary {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: PlatformRole | null;
  /** Every `user_role` row, sorted: `project-auth.ts` narrows them to the configured list. */
  readonly roles: readonly string[];
  /** Milliseconds since the epoch. */
  readonly createdAt: number;
  readonly hasLiveSessions: boolean;
}

/** One invite as an admin sees it: `id` names it, and nothing derives from its token. */
export interface InviteSummary {
  readonly id: string;
  readonly email: string | null;
  readonly role: PlatformRole | null;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly usedAt: number | null;
}

/** `no-account`: no such user. `last-admin`: refused, since no admin would remain. */
export type RoleChange = "changed" | "unchanged" | "last-admin" | "no-account";

/** What one account holds: its platform role and every `user_role` row, sorted. */
export interface HeldRoles {
  readonly platformRole: PlatformRole | null;
  readonly roles: readonly string[];
}

/** Exactly as `sqlite_master` stores them, so a reopen compares them byte for byte. */
const OWN_TABLES: Readonly<Record<string, string>> = Object.freeze({
  platform_role: `CREATE TABLE platform_role (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('author', 'admin'))
)`,
  admitted_user: `CREATE TABLE admitted_user (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
)`,
  user_role: `CREATE TABLE user_role (
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role NOT IN ('author', 'admin')),
  PRIMARY KEY (user_id, role)
)`,
  invite: `CREATE TABLE invite (
  token_hash TEXT PRIMARY KEY NOT NULL,
  id TEXT NOT NULL UNIQUE,
  email TEXT,
  role TEXT CHECK (role IN ('author', 'admin')),
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
)`,
});

/** What `getMigrations` reports, narrowed to what the format check reads. */
export interface AccountStoreMigrations {
  readonly toBeCreated: readonly unknown[];
  readonly toBeAdded: readonly unknown[];
  readonly toBeAddedIndexes: readonly unknown[];
  runMigrations(): Promise<void>;
}

/** A bound SQLite value, as `node:sqlite` takes it. */
type AccountValue = string | number | bigint | null | Uint8Array;

/** The `node:sqlite` surface the store reads and writes through. */
export interface AccountDatabase {
  prepare(sql: string): {
    get(...parameters: AccountValue[]): Record<string, unknown> | undefined;
    all(...parameters: AccountValue[]): Record<string, unknown>[];
    run(...parameters: AccountValue[]): unknown;
  };
  exec(sql: string): void;
  readonly isOpen: boolean;
  close(): void;
}

/**
 * The browser profile's store, which `node:sqlite` cannot open there: one database in a storage
 * pool (`@karst/os/browser-sqlite`), and the shape of it the library is given.
 */
export interface PooledAccountDatabase {
  readonly file: string;
  readonly database: AccountDatabase;
  /** better-auth detects it as a better-sqlite3 handle and runs Kysely's SQLite dialect over it. */
  readonly libraryDatabase: object;
}

/** An open store: the one connection every reader and writer of the accounts database shares. */
export interface AccountStore {
  readonly directory: string;
  readonly file: string;
  readonly secret: string;
  readonly database: AccountDatabase;
  /** What better-auth opens: the connection itself natively. */
  readonly libraryDatabase: object;
  /** The unexpired sessions of the user holding this token, its own included. */
  liveSessionTokensOfHolder(token: string): readonly string[];
  sessionIsLive(token: string): boolean;
  /** Whose session row this token names, expired or not. */
  readSessionHolder(
    token: string,
  ): { readonly userId: string; readonly sessionId: string } | undefined;
  /** Throws when the delete cannot run; a token with no row is a clean no-op. */
  deleteSession(token: string): void;
  readPlatformRole(userId: string): PlatformRole | null;
  /** One statement, so a request's roles are one read. */
  readHeldRoles(userId: string): HeldRoles;
  /** Whether an invite, open sign-up or `set-role` let this user in; a role's removal leaves it. */
  isAdmitted(userId: string): boolean;
  /** The address the user signed up with; throws when no such user exists. */
  readUserEmail(userId: string): string;
  userExists(email: string): boolean;
  adminExists(): boolean;
  readValidInvite(tokenHash: string, now: number): ValidInvite | undefined;
  /*
   * The writes below are several statements, and the library holds a real transaction open on this
   * same connection across its own awaits. So each runs inside `exclusive` (`project-auth.ts`),
   * which takes the connection's turn from the library; alone, it would join a stranger's
   * transaction and vanish with that transaction's rollback.
   */
  /** Replaces every unused admin invite. False, changing nothing, when an admin exists. */
  replaceAdminInvite(invite: {
    readonly tokenHash: string;
    readonly now: number;
    readonly expiresAt: number;
  }): boolean;
  /**
   * `claim-admin` when the invite's role is admin: marks the invite used, admits the user and writes
   * the invite's role, if it has one, never lowering one already held. False, changing nothing, when
   * the invite is used, expired, unknown or bound to another email.
   */
  claimInvite(claim: InviteClaim): boolean;
  /** An open admission's row, so tightening `auth.signup` later stops new accounts, not this one. */
  admitUser(userId: string): void;
  /** Sessions, accounts, any role row and the admission cascade. */
  deleteUser(userId: string): void;
  listAccounts(now: number): readonly AccountSummary[];
  listInvites(): readonly InviteSummary[];
  /**
   * Writes the role row, or removes it for `null`, and admits the user, so one who had no admission
   * can then sign in. Refuses when no admin would remain with this change applied: every admin's
   * change passes this one lock, so two concurrent demotions leave the one the first of them did not
   * remove.
   */
  setPlatformRole(userId: string, role: PlatformRole | null): RoleChange;
  /**
   * Replaces the user's `user_role` rows with `roles`, so an edit also drops a row whose role the
   * configuration has since removed. `changed` compares with `visible`, what the admin was shown.
   */
  setUserRoles(
    userId: string,
    roles: readonly string[],
    visible: (held: readonly string[]) => readonly string[],
  ): "changed" | "unchanged" | "no-account";
  createInvite(invite: {
    readonly id: string;
    readonly tokenHash: string;
    readonly email: string | null;
    readonly role: PlatformRole | null;
    readonly now: number;
    readonly expiresAt: number;
  }): void;
  /** Used, expired or live alike; an id with no row is a clean no-op. */
  deleteInvite(id: string): void;
  deleteSessionsOfUser(userId: string): void;
  close(): void;
}

function storeFormat(database: AccountDatabase): number {
  const row = database.prepare("PRAGMA user_version").get();
  return row?.user_version as number;
}

function readSecret(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * The secret is generated once. It reaches its final name complete: `link` is an exclusive create
 * that carries the written bytes, so a concurrent loser reads the winner's secret, never a torn one.
 */
export function openAccountSecret(directory: string): string {
  const file = join(directory, SECRET_FILE);
  let secret = readSecret(file);
  if (secret === undefined) {
    const pending = `${file}.${globalThis.crypto.randomUUID()}`;
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(SECRET_BYTES));
    writeFileSync(pending, Buffer.from(bytes).toString("base64url"), {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
    try {
      linkSync(pending, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    } finally {
      rmSync(pending);
    }
    secret = readSecret(file);
  }
  if (secret?.length !== SECRET_LENGTH) {
    throw new AccountStoreRefusal(directory, "secret-unreadable", `${file} is not a store secret`);
  }
  chmodSync(file, 0o600);
  return secret;
}

/**
 * Cookies ignore ports, so two projects on one host need distinct names. The secret gives them that
 * and lasts as long as the sessions do: a project id does not, because Reset keeps accounts and
 * mints a new id, which would change the name and silently sign the admin out. Domain-separated,
 * since the name is public and the secret signs cookies.
 */
export async function projectCookiePrefix(secret: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`karst-cookie-prefix\0${secret}`),
  );
  return `karst-${Buffer.from(digest).toString("hex").slice(0, 12)}`;
}

/**
 * Refusals come before anything is generated or converted, so a refused reopen leaves the database
 * and secret as it found them. The format is read before the secret: a first open generates the
 * secret before it writes the format, so a nonzero format with no secret means the secret is gone,
 * even with another first open running, and a new one would silently invalidate every session and
 * make the encrypted provider tokens unreadable.
 */
function openDatabase(directory: string): {
  file: string;
  database: DatabaseSync;
  secret: string;
} {
  const file = join(directory, DATABASE_FILE);
  // Precreated so SQLite's `-wal` and `-shm` siblings inherit 0600. Siblings an earlier run left
  // keep their modes; the directory's 0700 is what protects them.
  closeSync(openSync(file, "a", 0o600));
  chmodSync(file, 0o600);
  // Read when a native store opens: the browser profile has no `node:sqlite`, and its store never
  // reaches this.
  const { DatabaseSync: Database } = process.getBuiltinModule("node:sqlite");
  const database = new Database(file, { timeout: BUSY_TIMEOUT_MS });
  try {
    const format = storeFormat(database);
    if (format !== 0 && format !== ACCOUNT_STORE_FORMAT) {
      throw new AccountStoreRefusal(
        directory,
        "format-version",
        `${file} has format ${format}, this build reads ${ACCOUNT_STORE_FORMAT}`,
      );
    }
    if (format !== 0 && readSecret(join(directory, SECRET_FILE)) === undefined) {
      throw new AccountStoreRefusal(
        directory,
        "secret-unreadable",
        `${join(directory, SECRET_FILE)} is missing beside a store that holds accounts`,
      );
    }
    const secret = openAccountSecret(directory);
    database.exec("PRAGMA journal_mode = WAL");
    database.exec("PRAGMA foreign_keys = ON");
    return { file, database, secret };
  } catch (error) {
    database.close();
    throw error;
  }
}

/**
 * The pool has no file beside the database, so the secret is a row of it, written by the first open
 * before the format. The refusals match the native store's and come before anything is written.
 */
function openPooledDatabase(
  directory: string,
  pooled: PooledAccountDatabase,
): { file: string; database: AccountDatabase; secret: string } {
  const { file, database } = pooled;
  const format = storeFormat(database);
  if (format !== 0 && format !== ACCOUNT_STORE_FORMAT) {
    throw new AccountStoreRefusal(
      directory,
      "format-version",
      `${file} has format ${format}, this build reads ${ACCOUNT_STORE_FORMAT}`,
    );
  }
  const stored = () =>
    ownTableSql(database, "store_secret") === undefined
      ? undefined
      : (database.prepare("SELECT secret FROM store_secret").get()?.secret as string | undefined);
  let secret = stored();
  if (secret === undefined && format !== 0) {
    throw new AccountStoreRefusal(
      directory,
      "secret-unreadable",
      `${file} holds accounts and no secret`,
    );
  }
  if (secret === undefined) {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(SECRET_BYTES));
    database.exec(
      "CREATE TABLE IF NOT EXISTS store_secret (secret TEXT NOT NULL CHECK (length(secret) = 43))",
    );
    database
      .prepare("INSERT INTO store_secret (secret) VALUES (?)")
      .run(Buffer.from(bytes).toString("base64url"));
    secret = stored();
  }
  if (secret?.length !== SECRET_LENGTH) {
    throw new AccountStoreRefusal(directory, "secret-unreadable", `${file} has no store secret`);
  }
  database.exec("PRAGMA foreign_keys = ON");
  return { file, database, secret };
}

/**
 * Opens the directory, secret and connection, or with `pooled` that database and its secret row.
 * The tables come from `prepareAccountStore`.
 */
export function openAccountStore(directory: string, pooled?: PooledAccountDatabase): AccountStore {
  let opened: { file: string; database: AccountDatabase; secret: string };
  try {
    if (pooled !== undefined) opened = openPooledDatabase(directory, pooled);
    else {
      mkdirSync(dirname(directory), { recursive: true });
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      chmodSync(directory, 0o700);
      opened = openDatabase(directory);
    }
  } catch (error) {
    if (error instanceof AccountStoreRefusal) throw error;
    throw new AccountStoreRefusal(directory, "open-failed", (error as Error).message);
  }
  const { file, database, secret } = opened;
  const libraryDatabase = pooled?.libraryDatabase ?? database;
  const writePlatformRole = (userId: string, role: PlatformRole) =>
    database
      .prepare(
        "INSERT INTO platform_role (user_id, role) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET role = excluded.role",
      )
      .run(userId, role);
  const store: AccountStore = Object.freeze<AccountStore>({
    directory,
    file,
    secret,
    database,
    libraryDatabase,
    liveSessionTokensOfHolder(token) {
      const now = Date.now();
      return database
        .prepare(
          "SELECT token, expiresAt FROM session WHERE userId = (SELECT userId FROM session WHERE token = ?)",
        )
        .all(token)
        .filter((row) => Date.parse(row.expiresAt as string) > now)
        .map((row) => row.token as string);
    },
    sessionIsLive(token) {
      const row = database.prepare("SELECT expiresAt FROM session WHERE token = ?").get(token);
      return row !== undefined && Date.parse(row.expiresAt as string) > Date.now();
    },
    readSessionHolder(token) {
      const row = database.prepare("SELECT id, userId FROM session WHERE token = ?").get(token);
      return row === undefined
        ? undefined
        : { userId: row.userId as string, sessionId: row.id as string };
    },
    deleteSession(token: string) {
      database.prepare("DELETE FROM session WHERE token = ?").run(token);
    },
    readPlatformRole(userId) {
      const row = database.prepare("SELECT role FROM platform_role WHERE user_id = ?").get(userId);
      return row === undefined ? null : (row.role as PlatformRole);
    },
    readHeldRoles(userId) {
      const row = database
        .prepare(
          `SELECT
             (SELECT role FROM platform_role WHERE user_id = ?1) AS platform_role,
             (SELECT json_group_array(role) FROM (SELECT role FROM user_role WHERE user_id = ?1 ORDER BY role)) AS roles`,
        )
        .get(userId)!;
      return Object.freeze({
        platformRole: row.platform_role as PlatformRole | null,
        roles: Object.freeze(JSON.parse(row.roles as string) as string[]),
      });
    },
    isAdmitted(userId) {
      return (
        database.prepare("SELECT 1 FROM admitted_user WHERE user_id = ?").get(userId) !== undefined
      );
    },
    readUserEmail(userId) {
      const row = database.prepare(`SELECT email FROM "user" WHERE id = ?`).get(userId);
      if (row === undefined) throw new Error("session for a user with no row");
      return row.email as string;
    },
    userExists(email) {
      return database.prepare(`SELECT 1 FROM "user" WHERE email = ?`).get(email) !== undefined;
    },
    adminExists() {
      return (
        database
          .prepare("SELECT 1 AS found FROM platform_role WHERE role = 'admin' LIMIT 1")
          .get() !== undefined
      );
    },
    readValidInvite(tokenHash, now) {
      const row = database
        .prepare(
          "SELECT email, role FROM invite WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
        )
        .get(tokenHash, now);
      return row === undefined
        ? undefined
        : { email: row.email as string | null, role: row.role as PlatformRole | null };
    },
    replaceAdminInvite({ tokenHash, now, expiresAt }) {
      if (store.adminExists()) return false;
      database.prepare("DELETE FROM invite WHERE role = 'admin' AND used_at IS NULL").run();
      database
        .prepare(
          "INSERT INTO invite (token_hash, id, email, role, expires_at, used_at, created_at) VALUES (?, ?, NULL, 'admin', ?, NULL, ?)",
        )
        .run(tokenHash, globalThis.crypto.randomUUID(), expiresAt, now);
      return true;
    },
    claimInvite({ tokenHash, userId, now }) {
      const invite = store.readValidInvite(tokenHash, now);
      if (invite === undefined) return false;
      if (invite.email !== null) {
        if (store.readUserEmail(userId).toLowerCase() !== invite.email.toLowerCase()) return false;
      }
      database.prepare("UPDATE invite SET used_at = ? WHERE token_hash = ?").run(now, tokenHash);
      store.admitUser(userId);
      const held = store.readPlatformRole(userId);
      if (invite.role !== null && (held === null || ROLE_RANK[invite.role] > ROLE_RANK[held])) {
        writePlatformRole(userId, invite.role);
      }
      return true;
    },
    admitUser(userId) {
      database
        .prepare("INSERT INTO admitted_user (user_id) VALUES (?) ON CONFLICT (user_id) DO NOTHING")
        .run(userId);
    },
    deleteUser(userId) {
      database.prepare(`DELETE FROM "user" WHERE id = ?`).run(userId);
    },
    listAccounts(now) {
      const live = new Set(
        database
          .prepare("SELECT userId, expiresAt FROM session")
          .all()
          .filter((row) => Date.parse(row.expiresAt as string) > now)
          .map((row) => row.userId as string),
      );
      return database
        .prepare(
          `SELECT u.id, u.email, u.name, u.createdAt, r.role,
             (SELECT json_group_array(role) FROM (SELECT role FROM user_role WHERE user_id = u.id ORDER BY role)) AS roles
           FROM "user" u LEFT JOIN platform_role r ON r.user_id = u.id ORDER BY u.createdAt, u.id`,
        )
        .all()
        .map((row) =>
          Object.freeze({
            id: row.id as string,
            email: row.email as string,
            name: row.name as string,
            role: row.role as PlatformRole | null,
            roles: Object.freeze(JSON.parse(row.roles as string) as string[]),
            createdAt: Date.parse(row.createdAt as string),
            hasLiveSessions: live.has(row.id as string),
          }),
        );
    },
    listInvites() {
      return database
        .prepare(
          "SELECT id, email, role, created_at, expires_at, used_at FROM invite ORDER BY created_at, id",
        )
        .all()
        .map((row) =>
          Object.freeze({
            id: row.id as string,
            email: row.email as string | null,
            role: row.role as PlatformRole,
            createdAt: row.created_at as number,
            expiresAt: row.expires_at as number,
            usedAt: row.used_at as number | null,
          }),
        );
    },
    setPlatformRole(userId, role) {
      if (database.prepare(`SELECT 1 FROM "user" WHERE id = ?`).get(userId) === undefined) {
        return "no-account";
      }
      const otherAdmin = database
        .prepare("SELECT 1 FROM platform_role WHERE role = 'admin' AND user_id <> ? LIMIT 1")
        .get(userId);
      if (role !== "admin" && otherAdmin === undefined) return "last-admin";
      const held = store.readPlatformRole(userId);
      store.admitUser(userId);
      if (role === null) {
        database.prepare("DELETE FROM platform_role WHERE user_id = ?").run(userId);
      } else {
        writePlatformRole(userId, role);
      }
      return held === role ? "unchanged" : "changed";
    },
    setUserRoles(userId, roles, visible) {
      if (database.prepare(`SELECT 1 FROM "user" WHERE id = ?`).get(userId) === undefined) {
        return "no-account";
      }
      const before = visible(store.readHeldRoles(userId).roles);
      database.prepare("DELETE FROM user_role WHERE user_id = ?").run(userId);
      const insert = database.prepare("INSERT INTO user_role (user_id, role) VALUES (?, ?)");
      for (const role of roles) insert.run(userId, role);
      return before.length === roles.length && roles.every((role) => before.includes(role))
        ? "unchanged"
        : "changed";
    },
    createInvite({ id, tokenHash, email, role, now, expiresAt }) {
      database
        .prepare(
          "INSERT INTO invite (token_hash, id, email, role, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)",
        )
        .run(tokenHash, id, email, role, expiresAt, now);
    },
    deleteInvite(id) {
      database.prepare("DELETE FROM invite WHERE id = ?").run(id);
    },
    deleteSessionsOfUser(userId) {
      database.prepare("DELETE FROM session WHERE userId = ?").run(userId);
    },
    close() {
      if (database.isOpen) database.close();
    },
  });
  return store;
}

function ownTableSql(database: AccountDatabase, name: string): string | undefined {
  const row = database
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name);
  return row?.sql as string | undefined;
}

/**
 * Creates the store on first open and checks its schema afterwards; the checks only read. Format 0
 * means no open finished, so a first open interrupted part way runs again: the library's plan
 * covers only what is missing. The format is written last.
 */
async function prepareFormat(
  store: AccountStore,
  migrations: () => Promise<AccountStoreMigrations>,
): Promise<void> {
  const { database, directory, file } = store;
  const format = storeFormat(database);
  const plan = await migrations();
  if (format === 0) await plan.runMigrations();
  else if (plan.toBeCreated.length + plan.toBeAdded.length + plan.toBeAddedIndexes.length > 0) {
    throw new AccountStoreRefusal(
      directory,
      "pending-migrations",
      `${file} does not match this build's account schema`,
    );
  }
  for (const [name, sql] of Object.entries(OWN_TABLES)) {
    const existing = ownTableSql(database, name);
    if (existing === undefined && format === 0) database.exec(sql);
    else if (existing !== sql) {
      throw new AccountStoreRefusal(
        directory,
        "own-table-changed",
        `table ${name} in ${file} does not match this build`,
      );
    }
  }
  if (format === 0) database.exec(`PRAGMA user_version = ${ACCOUNT_STORE_FORMAT}`);
}

/** Runs to completion before the instance exists, so before the port listens. */
export async function prepareAccountStore(
  store: AccountStore,
  migrations: () => Promise<AccountStoreMigrations>,
): Promise<void> {
  try {
    await prepareFormat(store, migrations);
  } catch (error) {
    if (error instanceof AccountStoreRefusal) throw error;
    throw new AccountStoreRefusal(store.directory, "open-failed", (error as Error).message);
  }
}
