/**
 * A browser project's database store is serving's: serving owns the SQLite or PGlite
 * infrastructure (its Worker and the frame server on `sqlite.sock` or `pglite.sock`), so a page's
 * database read never waits on authoring. Authoring's lifecycle reaches it through one request
 * family, `ServingPortsV1.databaseStore(member, ...args)`, whose answers are data; this module holds
 * serving's end ({@link serveDatabaseStoreV1}) and authoring's infrastructure ports over it.
 *
 * - **Lease.** Serving opens a store only on authoring's request, and authoring verifies its
 *   mutation lease before each request that may open or change it, where the infrastructure did:
 *   SQLite's `binding`, every PGlite member. The store's own Web Lock still excludes a second owner.
 * - **Client.** `withDatabasePort` stays with authoring: it asks for the binding and connects as a
 *   client over the store's socket, as a host child does, so a data tool adds no hop.
 * - **Close.** The lifecycle's `stop` requests `stop` after its hosts stopped; serving's close stops a
 *   store opened since (after authoring's death, or a host stop that failed, so the lifecycle never
 *   asked). A host still running then loses its connection: its open transaction rolls back and
 *   its next statement or commit fails, while every acknowledged commit stays in the store.
 */
import { join } from "node:path";

import type { DatabasePort } from "@karst/app-host/pglite-database";

import { verifyProjectMutationLease, type ProjectMutationLease } from "./mutation-lease.js";
import type { PgliteInfrastructurePort } from "./pglite-infrastructure.js";
import type {
  BorrowedPgliteBindingV1,
  BorrowedSqliteBindingV1,
  BorrowedSqliteBrowserStoreBindingV1,
} from "./pglite-runtime-manifest.js";
import { connectBorrowedPGlite, connectBorrowedSqliteStore } from "./pglite-transport.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import type { SqliteInfrastructurePort } from "./sqlite-infrastructure.js";

const MEMBERS = [
  "inspect",
  "binding",
  "ensure",
  "validateRetainedBinding",
  "serving",
  "stop",
] as const;

/** A member of the store family: the infrastructure ports' members besides `withDatabasePort`. */
export type DatabaseStoreMemberV1 = (typeof MEMBERS)[number];

/** `ServingPortsV1.databaseStore`: one member of serving's store, by name. */
export type DatabaseStoreRequestV1 = (
  member: DatabaseStoreMemberV1,
  ...args: readonly unknown[]
) => Promise<unknown>;

/** Serving's store: a browser infrastructure without its client. */
export type ServedDatabaseStoreV1 = {
  readonly [Member in DatabaseStoreMemberV1]?: (...args: never[]) => unknown;
};

/**
 * Serving's end: `request` answers a member, and `stop` stops the store when an opening request
 * (`binding`, `ensure`) reached it after the last `stop` that succeeded (authoring's lifecycle
 * could not stop it). Reads open nothing, so a status poll after the lifecycle's stop leaves the
 * close nothing to do. The store runs its members in arrival order, so arrival numbers say which
 * came after. Serving's own stop is not lease-checked: it releases only the store it holds.
 */
export function serveDatabaseStoreV1(store: ServedDatabaseStoreV1): {
  readonly request: DatabaseStoreRequestV1;
  stop(): Promise<void>;
} {
  let arrived = 0;
  let used = 0;
  let stopped = 0;
  const call = async (member: string, args: readonly unknown[]): Promise<unknown> => {
    const method = (MEMBERS as readonly string[]).includes(member)
      ? (store[member as DatabaseStoreMemberV1] as ((...args: unknown[]) => unknown) | undefined)
      : undefined;
    if (method === undefined) throw new TypeError(`the browser database store has no ${member}`);
    const at = (arrived += 1);
    if (member === "binding" || member === "ensure") used = at;
    const answer = await method.apply(store, [...args]);
    if (member === "stop") stopped = Math.max(stopped, at);
    return answer;
  };
  return Object.freeze({
    request: (member, ...args) => call(member, args),
    async stop() {
      if (used > stopped) await call("stop", []);
    },
  });
}

export interface BrowserStoreClientOptionsV1 {
  readonly project: ValidatedProjectRoot;
  readonly lease: ProjectMutationLease;
  /** Serving's `databaseStore`. */
  readonly request: DatabaseStoreRequestV1;
}

/** A client of the store's frame server for one operation, as a host child connects. */
async function withClient<T>(
  connect: () => Promise<{ readonly port: DatabasePort; close(): Promise<void> }>,
  operation: (port: DatabasePort) => Promise<T>,
): Promise<T> {
  const client = await connect();
  try {
    return await operation(client.port);
  } finally {
    await client.close();
  }
}

/** Authoring's SQLite infrastructure: serving's store over requests. */
export function browserSqliteStoreV1(
  options: BrowserStoreClientOptionsV1,
): SqliteInfrastructurePort {
  const { project, lease, request } = options;
  const socketPath = join(project.socketsDirectory, "sqlite.sock");
  const binding = async () => {
    await verifyProjectMutationLease(project, lease);
    return (await request("binding")) as BorrowedSqliteBrowserStoreBindingV1;
  };
  return Object.freeze({
    inspect: async () => (await request("inspect")) as "absent" | "present",
    binding,
    validateRetainedBinding: async (value: BorrowedSqliteBindingV1, fileRequired: boolean) => {
      await request("validateRetainedBinding", value, fileRequired);
    },
    serving: async () => (await request("serving")) as boolean,
    stop: async () => {
      await request("stop");
    },
    async withDatabasePort<T>(operation: (port: DatabasePort) => Promise<T>): Promise<T> {
      const { worker } = await binding();
      const { installBrowserSqlitePhysicalEngine } =
        await import("@karst/app-host/sqlite-browser-database");
      await installBrowserSqlitePhysicalEngine();
      return withClient(
        () => connectBorrowedSqliteStore({ socketPath, binding: worker }),
        operation,
      );
    },
  });
}

/**
 * Authoring's PGlite infrastructure: serving's store over requests. Its members run one at a time,
 * a client's operation included, so a stop waits for a data tool's write as it did in one realm.
 * `ensure` takes no `onLaunching`: the lifecycle passes one only to a native worker.
 */
export function browserPGliteStoreV1(
  options: BrowserStoreClientOptionsV1,
): PgliteInfrastructurePort {
  const { project, lease, request } = options;
  const socketPath = join(project.socketsDirectory, "pglite.sock");
  let tail: Promise<unknown> = Promise.resolve();
  const serialized = <T>(operation: () => Promise<T>): Promise<T> => {
    const run = async () => {
      await verifyProjectMutationLease(project, lease);
      return operation();
    };
    const result = tail.then(run, run);
    tail = result.catch(() => undefined);
    return result;
  };
  /** A member that takes no arguments: nothing a caller adds crosses. */
  const member =
    <T>(name: DatabaseStoreMemberV1) =>
    (): Promise<T> =>
      serialized(async () => (await request(name)) as T);
  return Object.freeze({
    inspect: member<Awaited<ReturnType<PgliteInfrastructurePort["inspect"]>>>("inspect"),
    ensure: member<BorrowedPgliteBindingV1>("ensure"),
    binding: member<BorrowedPgliteBindingV1>("binding"),
    validateRetainedBinding: (value: BorrowedPgliteBindingV1) =>
      serialized(async () => {
        await request("validateRetainedBinding", value);
      }),
    stop: member<void>("stop"),
    withDatabasePort: <T>(operation: (port: DatabasePort) => Promise<T>): Promise<T> =>
      serialized(async () => {
        const { binding } = (await request("binding")) as BorrowedPgliteBindingV1;
        return withClient(() => connectBorrowedPGlite({ socketPath, binding }), operation);
      }),
  });
}
