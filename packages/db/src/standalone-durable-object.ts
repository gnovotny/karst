import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";

import { connectSaveAtEnd } from "./standalone-save-at-end";
import type { CommitMode, StandaloneCurrentUser } from "./standalone-scope";
import type { StandaloneCollectionSchema } from "./standalone-schema";
import { isNodeWithoutWorkersRuntime, workersBinding, workersRuntime } from "./standalone-workers";

export type { StandaloneCollectionSchema } from "./standalone-schema";
export {
  commitModeOf,
  declareCommitMode,
  markAuthoredThrow,
  registerAuthoredClass,
  runInRequestScope,
  serverErrorAnswer,
  wrapServerFunctionInvocation,
  type CommitMode,
  type StandaloneCurrentUser,
} from "./standalone-scope";

/** Each migration's SQL by its folder name under `drizzle/`, as `drizzle-kit generate` writes them. */
export type Migrations = Readonly<Record<string, string>>;

/** The calls the object makes of its SQLite storage (`ctx.storage`). */
export interface ObjectStorage {
  readonly sql: {
    exec(sql: string, ...bindings: unknown[]): { raw(): Iterable<unknown[]> };
  };
  /** Runs `closure` in one transaction: a throw rolls back every statement it ran. */
  transactionSync<T>(closure: () => T): T;
}

/** The calls the object makes of its state (`ctx`). */
export interface ObjectState {
  readonly storage: ObjectStorage;
}

/** One SQL statement and the values it binds. */
export interface Statement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** The object's RPC methods, as a stub offers them. */
export interface KarstDataStub {
  read(sql: string, params: readonly unknown[]): Promise<unknown[][]>;
  commit(statements: readonly Statement[]): Promise<void>;
}

/** The calls the binding makes of the Durable Object namespace (`env.DATA`). */
export interface KarstDataNamespace {
  idFromName(name: string): unknown;
  get(id: never): KarstDataStub;
}

/** The migrations `connect` registered; the object applies them when it starts. */
let registered: Migrations | undefined;

/**
 * Runs `run` in one storage transaction. `transactionSync` commits when its callback returns, so
 * an async callback would commit the statements it ran before its first `await` and run the rest
 * outside any transaction. A callback that returns a promise throws instead, which rolls back the
 * statements it ran before that `await`; the rest still run afterwards, outside the transaction.
 */
export function transactionSync(storage: ObjectStorage, run: () => void): void {
  storage.transactionSync(() => {
    const result: unknown = run();
    if (typeof (result as { then?: unknown } | undefined)?.then === "function")
      throw new TypeError("a Durable Object transaction takes a synchronous callback");
  });
}

/**
 * The Workers runtime's `DurableObject`, which gives the object its RPC methods. Node, which loads
 * the built Worker to render a client-mode shell, has no `cloudflare:workers` and never constructs
 * the object, so there the class extends a plain base; any other import failure throws.
 */
const DurableObjectBase = await workersRuntime().then(
  (runtime) => runtime.DurableObject as unknown as new (ctx: ObjectState, env: unknown) => object,
  (error: unknown) => {
    if (!isNodeWithoutWorkersRuntime(error)) throw error;
    return class {} as new (ctx: ObjectState, env: unknown) => object;
  },
);

/**
 * The export's SQLite Durable Object: one database for every Worker instance. Its constructor
 * applies the migrations `connect` registered with Drizzle's synchronous migrator, so the object
 * takes no call before they are applied, and a failure fails its construction; `read` runs one
 * query and `commit` a request's statements in one transaction.
 */
export class KarstData extends DurableObjectBase {
  readonly #storage: ObjectStorage;

  constructor(ctx: ObjectState, env: unknown) {
    super(ctx, env);
    this.#storage = ctx.storage;
    const migrations = registered;
    if (migrations === undefined)
      throw new Error(
        "KarstData started before connect() from karst/db/durable-object registered the migrations",
      );
    migrate(drizzle(ctx.storage as never), { migrations: { ...migrations } });
  }

  read(sql: string, params: readonly unknown[]): unknown[][] {
    return [...this.#storage.sql.exec(sql, ...params).raw()];
  }

  commit(statements: readonly Statement[]): void {
    transactionSync(this.#storage, () => {
      for (const { sql, params } of statements) this.#storage.sql.exec(sql, ...params);
    });
  }
}

/**
 * Binds the export's collection operations to the `KarstData` Durable Object whose
 * `wrangler.jsonc` binding is named `binding` (`"DATA"`; the Worker exports the class), read from
 * `env` at the first data call. Every call goes to the one object named `karst`; a request's writes
 * are saved at its end as one transaction there (save-at-end). The object applies `migrations`
 * when it starts. Importing this module installs nothing: only `connect` does.
 */
export function connect(
  input: StandaloneCollectionSchema,
  options: {
    readonly binding: string;
    readonly migrations: Migrations;
    readonly commit?: CommitMode;
    readonly currentUser?: StandaloneCurrentUser;
  },
): void {
  const { binding, migrations, ...rest } = options;
  registered = migrations;
  const object = async () => {
    const objects = await workersBinding<KarstDataNamespace>(binding);
    return objects.get(objects.idFromName("karst") as never);
  };
  connectSaveAtEnd(input, {
    ...rest,
    store: {
      read: async (sql, params) => (await object()).read(sql, params),
      commit: async (statements) => (await object()).commit(statements),
    },
  });
}
