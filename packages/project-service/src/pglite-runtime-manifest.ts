import { dirname, join } from "node:path";
import { canonicalDigest } from "./atomic-store.js";
import { SQLITE_STORE_NAME } from "@karst/os/sqlite-worker-protocol";
import { ownPGliteWorkerBinding, type PGliteWorkerBindingV1 } from "./pglite-transport.js";

const B3 = /^b3:[0-9a-f]{32}$/u;
const TOKEN = /^[0-9a-f]{32}$/u;
/**
 * A browser project's PGlite store: PGlite's OPFS access-handle-pool VFS on the OPFS root directory
 * `.karst-pglite-<32 hex>`. Its Web Lock is `karst/pglite/<32 hex>`.
 */
export const BROWSER_PGLITE_STORE_NAME = /^opfs-ahp:\/\/\.karst-pglite-[0-9a-f]{32}$/u;

function record(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("PGlite runtime manifest is invalid");
  }
  const row = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  if (
    required.some((key) => !Object.hasOwn(row, key)) ||
    Object.keys(row).some((key) => !allowed.has(key))
  ) {
    throw new TypeError("PGlite runtime manifest is invalid");
  }
  return row;
}

export interface BorrowedPgliteBindingV1 {
  readonly kind: "pglite-project";
  readonly resourceManifestDigest: `b3:${string}`;
  readonly socketPath: string;
  readonly binding: PGliteWorkerBindingV1;
  /** The browser service process signs the exact OPFS store instead of a Node dataDir dev/ino. */
  readonly storeName?: string;
}

export function ownBorrowedPgliteBinding(value: unknown): BorrowedPgliteBindingV1 {
  const row = record(
    value,
    ["kind", "resourceManifestDigest", "socketPath", "binding"],
    ["storeName"],
  );
  if (
    row.kind !== "pglite-project" ||
    typeof row.socketPath !== "string" ||
    row.socketPath.length === 0 ||
    typeof row.resourceManifestDigest !== "string" ||
    !B3.test(row.resourceManifestDigest) ||
    (row.storeName !== undefined &&
      (typeof row.storeName !== "string" || !BROWSER_PGLITE_STORE_NAME.test(row.storeName)))
  ) {
    throw new TypeError("borrowed PGlite binding is invalid");
  }
  const binding = ownPGliteWorkerBinding(row.binding);
  if (
    !/^local-app:[a-z0-9][a-z0-9_-]{0,127}$/u.test(binding.projectInstanceId) ||
    !/^\d+$/u.test(binding.incarnation) ||
    !TOKEN.test(binding.token) ||
    !B3.test(binding.manifestDigest)
  ) {
    throw new TypeError("borrowed PGlite identity is invalid");
  }
  return Object.freeze({
    kind: "pglite-project",
    resourceManifestDigest: row.resourceManifestDigest as `b3:${string}`,
    socketPath: row.socketPath,
    binding,
    ...(row.storeName === undefined ? {} : { storeName: row.storeName as string }),
  });
}

/** Where a SQLite project's database lives, relative to the project root (the child's cwd). */
export const SQLITE_DATABASE_RELATIVE_PATH = ".karst/runtime/sqlite";

export interface BorrowedSqliteFileBindingV1 {
  readonly kind: "sqlite-file";
  readonly path: typeof SQLITE_DATABASE_RELATIVE_PATH;
  readonly projectInstanceId: string;
  readonly resourceManifestDigest: `b3:${string}`;
}

/**
 * A browser project's store: one Worker owns its OPFS files for its whole life, and this binding reaches
 * that Worker's current incarnation over the frame transport. `socketPath` is relative to the project
 * root, as for PGlite. `projectInstanceId` is the registry's, never the per-boot `project-instance.json`.
 */
export interface BorrowedSqliteBrowserStoreBindingV1 {
  readonly kind: "sqlite-browser-store";
  readonly storeName: string;
  readonly projectInstanceId: string;
  readonly resourceManifestDigest: `b3:${string}`;
  readonly socketPath: string;
  readonly worker: PGliteWorkerBindingV1;
}

export type BorrowedSqliteBindingV1 =
  | BorrowedSqliteFileBindingV1
  | BorrowedSqliteBrowserStoreBindingV1;

const PROJECT_INSTANCE_ID = /^local-app:[a-z0-9][a-z0-9_-]{0,127}$/u;

export function ownBorrowedSqliteBinding(value: unknown): BorrowedSqliteBindingV1 {
  const kind = (value as { readonly kind?: unknown } | null | undefined)?.kind;
  if (kind === "sqlite-browser-store") {
    const row = record(value, [
      "kind",
      "storeName",
      "projectInstanceId",
      "resourceManifestDigest",
      "socketPath",
      "worker",
    ]);
    const worker = ownPGliteWorkerBinding(row.worker);
    if (
      typeof row.storeName !== "string" ||
      !SQLITE_STORE_NAME.test(row.storeName) ||
      typeof row.projectInstanceId !== "string" ||
      !PROJECT_INSTANCE_ID.test(row.projectInstanceId) ||
      typeof row.resourceManifestDigest !== "string" ||
      !B3.test(row.resourceManifestDigest) ||
      typeof row.socketPath !== "string" ||
      row.socketPath.length === 0 ||
      worker.projectInstanceId !== row.projectInstanceId ||
      !/^\d+$/u.test(worker.incarnation) ||
      !B3.test(worker.manifestDigest)
    ) {
      throw new TypeError("SQLite browser store binding is invalid");
    }
    return Object.freeze({
      kind: "sqlite-browser-store",
      storeName: row.storeName,
      projectInstanceId: row.projectInstanceId,
      resourceManifestDigest: row.resourceManifestDigest as `b3:${string}`,
      socketPath: row.socketPath,
      worker,
    });
  }
  const row = record(value, ["kind", "path", "projectInstanceId", "resourceManifestDigest"]);
  if (
    row.kind !== "sqlite-file" ||
    row.path !== SQLITE_DATABASE_RELATIVE_PATH ||
    typeof row.projectInstanceId !== "string" ||
    !PROJECT_INSTANCE_ID.test(row.projectInstanceId) ||
    typeof row.resourceManifestDigest !== "string" ||
    !B3.test(row.resourceManifestDigest)
  ) {
    throw new TypeError("SQLite binding is invalid");
  }
  return Object.freeze({
    kind: "sqlite-file",
    path: SQLITE_DATABASE_RELATIVE_PATH,
    projectInstanceId: row.projectInstanceId,
    resourceManifestDigest: row.resourceManifestDigest as `b3:${string}`,
  });
}

export interface ManifestedPgliteRuntime {
  readonly manifestDigest: string;
  readonly token: string;
  readonly generation: number;
  readonly acceptedVersionId: string;
  readonly viewMode?: "historical";
  readonly pglite?: BorrowedPgliteBindingV1;
  readonly sqlite?: BorrowedSqliteBindingV1;
  readonly managedDatabase?: Readonly<{
    readonly kind: "postgres-managed";
    readonly projectInstanceId: string;
    readonly resourceManifestDigest: string;
    readonly host: "127.0.0.1";
    readonly port: number;
    readonly user: "karst";
    readonly database: "karst";
  }>;
  readonly predecessor?: Readonly<{
    readonly acceptedVersionId: string;
    readonly artifactDigest: string;
  }>;
}

/** One owner for the child-visible, digest-bound database manifest projection. */
export function ownManifestedPgliteRuntime(value: unknown): ManifestedPgliteRuntime {
  const row = record(
    value,
    [
      "adapter",
      "kind",
      "projectRoot",
      "lease",
      "generation",
      "publicationRef",
      "acceptedVersionId",
      "acceptedHead",
      "acceptedRevisionId",
      "acceptedRecordId",
      "manifestDigest",
      "ownedResourceIds",
      "token",
      "endpoint",
      "candidateDirectory",
      "payloadPath",
      "pidPath",
      "launchOwnerPath",
      "resources",
    ],
    ["pglite", "sqlite", "managedDatabase", "predecessor", "viewMode"],
  );
  if (
    row.adapter !== "local-process-v1" ||
    row.kind !== "local-process-manifest-v3" ||
    typeof row.projectRoot !== "string" ||
    typeof row.acceptedVersionId !== "string" ||
    !Number.isSafeInteger(row.generation) ||
    (row.generation as number) < 1 ||
    typeof row.token !== "string" ||
    !TOKEN.test(row.token) ||
    typeof row.manifestDigest !== "string" ||
    !B3.test(row.manifestDigest)
  ) {
    throw new TypeError("PGlite runtime manifest identity is invalid");
  }
  if (row.viewMode !== undefined && row.viewMode !== "historical") {
    throw new TypeError("PGlite runtime viewing mode is invalid");
  }
  if (
    row.launchOwnerPath !==
    join(dirname(row.candidateDirectory as string), `.host-${row.token}`, "launch-owner.json")
  ) {
    throw new TypeError("PGlite runtime launch-owner path is invalid");
  }
  const { manifestDigest: _digest, ...projection } = row;
  if (canonicalDigest(projection) !== row.manifestDigest) {
    throw new TypeError("PGlite runtime manifest digest does not re-derive");
  }
  const resources = record(row.resources, [
    "applicationProcess",
    "httpSocket",
    "temporaryDirectory",
    "database",
    "schema",
    "container",
  ]);
  const database = record(
    resources.database,
    ["kind"],
    ["projectInstanceId", "resourceManifestDigest", "incarnation", "workerManifestDigest"],
  );
  const schema = record(resources.schema, ["kind"]);
  let pglite: BorrowedPgliteBindingV1 | undefined;
  let sqlite: BorrowedSqliteBindingV1 | undefined;
  let managedDatabase: ManifestedPgliteRuntime["managedDatabase"];
  if (row.sqlite !== undefined && database.kind !== "borrowed-sqlite") {
    throw new TypeError("PGlite runtime SQLite binding has no SQLite resource");
  }
  if (database.kind === "borrowed-sqlite") {
    sqlite = ownBorrowedSqliteBinding(row.sqlite);
    if (
      database.projectInstanceId !== sqlite.projectInstanceId ||
      database.resourceManifestDigest !== sqlite.resourceManifestDigest ||
      schema.kind !== "sqlite-schema" ||
      row.pglite !== undefined ||
      row.managedDatabase !== undefined
    ) {
      throw new TypeError("PGlite runtime SQLite binding is invalid");
    }
  } else if (database.kind === "borrowed-pglite") {
    pglite = ownBorrowedPgliteBinding(row.pglite);
    if (
      database.projectInstanceId !== pglite.binding.projectInstanceId ||
      database.resourceManifestDigest !== pglite.resourceManifestDigest ||
      database.incarnation !== pglite.binding.incarnation ||
      database.workerManifestDigest !== pglite.binding.manifestDigest ||
      schema.kind !== "pglite-schema" ||
      row.managedDatabase !== undefined
    ) {
      throw new TypeError("PGlite runtime borrowed binding is invalid");
    }
  } else if (database.kind === "borrowed-managed-postgres") {
    const managed = record(row.managedDatabase, [
      "kind",
      "projectInstanceId",
      "resourceManifestDigest",
      "host",
      "port",
      "user",
      "database",
    ]);
    if (
      schema.kind !== "managed-postgres-schema" ||
      database.projectInstanceId !== managed.projectInstanceId ||
      database.resourceManifestDigest !== managed.resourceManifestDigest ||
      managed.kind !== "postgres-managed" ||
      typeof managed.projectInstanceId !== "string" ||
      typeof managed.resourceManifestDigest !== "string" ||
      !B3.test(managed.resourceManifestDigest) ||
      managed.host !== "127.0.0.1" ||
      !Number.isInteger(managed.port) ||
      (managed.port as number) < 1 ||
      (managed.port as number) > 65_535 ||
      managed.user !== "karst" ||
      managed.database !== "karst" ||
      row.pglite !== undefined
    ) {
      throw new TypeError("PGlite runtime managed database binding is invalid");
    }
    managedDatabase = Object.freeze({
      kind: "postgres-managed" as const,
      projectInstanceId: managed.projectInstanceId,
      resourceManifestDigest: managed.resourceManifestDigest,
      host: "127.0.0.1" as const,
      port: managed.port as number,
      user: "karst" as const,
      database: "karst" as const,
    });
  } else if (
    database.kind !== "absent" ||
    schema.kind !== "absent" ||
    row.pglite !== undefined ||
    row.managedDatabase !== undefined
  ) {
    throw new TypeError("PGlite runtime resource has an invalid absence shape");
  }
  let predecessor: ManifestedPgliteRuntime["predecessor"];
  if (row.predecessor !== undefined) {
    const prior = record(row.predecessor, ["publication", "artifactDigest"]);
    const publication = record(prior.publication, [
      "publicationRef",
      "acceptedVersionId",
      "acceptedHead",
      "acceptedRevisionId",
      "acceptedRecordId",
    ]);
    if (
      typeof publication.acceptedVersionId !== "string" ||
      typeof prior.artifactDigest !== "string" ||
      !B3.test(prior.artifactDigest)
    ) {
      throw new TypeError("PGlite predecessor identity is invalid");
    }
    predecessor = Object.freeze({
      acceptedVersionId: publication.acceptedVersionId,
      artifactDigest: prior.artifactDigest,
    });
  }
  return Object.freeze({
    manifestDigest: row.manifestDigest,
    token: row.token,
    generation: row.generation as number,
    acceptedVersionId: row.acceptedVersionId,
    ...(row.viewMode === undefined ? {} : { viewMode: "historical" as const }),
    ...(pglite === undefined ? {} : { pglite }),
    ...(sqlite === undefined ? {} : { sqlite }),
    ...(managedDatabase === undefined ? {} : { managedDatabase }),
    ...(predecessor === undefined ? {} : { predecessor }),
  });
}
