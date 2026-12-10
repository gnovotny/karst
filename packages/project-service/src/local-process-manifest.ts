/**
 * The local process resource manifest's codecs (`local-process-manifest-v3`): owning a manifest,
 * its projection and resource ids, which the adapter (`local-process-lifecycle.ts`) writes and
 * serving reads.
 */
import { deeplyFrozen } from "@karst/nf-core";
import { isCanonicalId } from "@karst/crypto";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { dirname, join } from "node:path";
import { parseProjectInstanceId, type ProjectLeaseBindingV1 } from "./project-lifecycle.js";
import { canonicalDigest } from "./atomic-store.js";
import type { ProjectContentDigest } from "./publication-receipt.js";
import {
  ownManifestedPgliteRuntime,
  ownBorrowedPgliteBinding,
  ownBorrowedSqliteBinding,
} from "./pglite-runtime-manifest.js";
import type {
  FinalProjectHeadV2,
  LocalProcessDatabaseResource,
  LocalProcessManagedPostgresManifestBindingV1,
  LocalProcessResourceManifestV2,
  LocalProcessSchemaResource,
  LocalPublicationBinding,
} from "./local-process-lifecycle.js";

export const LOCAL_PROCESS_ADAPTER = "local-process-v1";
export const LOCAL_PROCESS_MANIFEST = "local-process-manifest-v3";

export const B3 = new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`, "u");
export const TOKEN = /^[0-9a-f]{32}$/u;

export function exactKeys(
  value: unknown,
  keys: readonly string[],
  at: string,
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort();
  const allowed = new Set([...keys, ...optional]);
  if (actual.some((key) => !allowed.has(key)) || keys.some((key) => !Object.hasOwn(record, key))) {
    throw new TypeError(`${at} keys are invalid`);
  }
  return record;
}

export function ownString(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${at} must be a non-empty string`);
  return value;
}

export function ownLease(value: unknown): ProjectLeaseBindingV1 {
  const row = exactKeys(value, ["root", "socketPath", "dev", "ino", "ownershipToken"], "lease");
  if (!Number.isSafeInteger(row.dev) || !Number.isSafeInteger(row.ino))
    throw new TypeError("lease identity is invalid");
  return Object.freeze({
    root: ownString(row.root, "lease.root"),
    socketPath: ownString(row.socketPath, "lease.socketPath"),
    dev: row.dev as number,
    ino: row.ino as number,
    ownershipToken: ownString(row.ownershipToken, "lease.ownershipToken"),
  });
}

export function ownHead(value: unknown, at: string): FinalProjectHeadV2 {
  const row = exactKeys(value, ["sessionId", "walEpoch", "seq", "projectId"], at);
  if (
    typeof row.sessionId !== "string" ||
    row.sessionId.length === 0 ||
    typeof row.walEpoch !== "string" ||
    row.walEpoch.length === 0 ||
    !Number.isSafeInteger(row.seq) ||
    (row.seq as number) < 0 ||
    !isCanonicalId("npr2_b3:", row.projectId)
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze({
    sessionId: row.sessionId,
    walEpoch: row.walEpoch,
    seq: row.seq as number,
    projectId: row.projectId as FinalProjectHeadV2["projectId"],
  });
}

export function ownAcceptedRevisionId(value: unknown, at: string): `apr2_b3:${string}` {
  if (!isCanonicalId("apr2_b3:", value)) throw new TypeError(`${at} is invalid`);
  return value;
}

export function ownAcceptedRecordId(value: unknown, at: string): `aprr3_b3:${string}` {
  if (!isCanonicalId("aprr3_b3:", value)) throw new TypeError(`${at} is invalid`);
  return value;
}

export function ownPublication(value: unknown): LocalPublicationBinding {
  const row = exactKeys(
    value,
    [
      "publicationRef",
      "acceptedVersionId",
      "acceptedHead",
      "acceptedRevisionId",
      "acceptedRecordId",
    ],
    "publication",
  );
  return Object.freeze({
    publicationRef: ownString(row.publicationRef, "publication.publicationRef"),
    acceptedVersionId: ownString(row.acceptedVersionId, "publication.acceptedVersionId"),
    acceptedHead: ownHead(row.acceptedHead, "publication.acceptedHead"),
    acceptedRevisionId: ownAcceptedRevisionId(
      row.acceptedRevisionId,
      "publication.acceptedRevisionId",
    ),
    acceptedRecordId: ownAcceptedRecordId(row.acceptedRecordId, "publication.acceptedRecordId"),
  });
}

export function ownManagedDatabaseManifest(
  value: unknown,
): LocalProcessManagedPostgresManifestBindingV1 {
  const row = exactKeys(
    value,
    ["kind", "projectInstanceId", "resourceManifestDigest", "host", "port", "user", "database"],
    "managed database binding",
  );
  const projectInstanceId = parseProjectInstanceId(row.projectInstanceId);
  if (
    row.kind !== "postgres-managed" ||
    row.host !== "127.0.0.1" ||
    row.user !== "karst" ||
    row.database !== "karst" ||
    !projectInstanceId.ok ||
    typeof row.resourceManifestDigest !== "string" ||
    !B3.test(row.resourceManifestDigest) ||
    !Number.isInteger(row.port) ||
    (row.port as number) < 1024 ||
    (row.port as number) > 65_535
  ) {
    throw new TypeError("managed database binding is invalid");
  }
  return Object.freeze({
    kind: "postgres-managed" as const,
    projectInstanceId: projectInstanceId.value,
    resourceManifestDigest: row.resourceManifestDigest as `b3:${string}`,
    host: "127.0.0.1" as const,
    port: row.port as number,
    user: "karst" as const,
    database: "karst" as const,
  });
}

export function manifestProjection(
  manifest: Omit<LocalProcessResourceManifestV2, "manifestDigest">,
): unknown {
  return manifest;
}

export function localProcessCandidateName(generation: number, token: string): string {
  return `g-${generation}-${token}`;
}

export function localProcessResourceIds(generation: number, token: string) {
  return Object.freeze({
    process: `local-process:${generation}:${token}:process`,
    socket: `local-process:${generation}:${token}:socket`,
    temporary: `local-process:${generation}:${token}:temporary`,
  });
}

/**
 * Manifests `ownLocalProcessManifest` returned and found deeply frozen. The checks read only a
 * manifest's own fields, so owning one of these again would re-derive the same value.
 */
const OWNED_MANIFESTS = new WeakSet<LocalProcessResourceManifestV2>();

export function ownLocalProcessManifest(value: unknown): LocalProcessResourceManifestV2 {
  if (OWNED_MANIFESTS.has(value as LocalProcessResourceManifestV2))
    return value as LocalProcessResourceManifestV2;
  const row = exactKeys(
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
    "local process manifest",
    ["pglite", "sqlite", "managedDatabase", "predecessor", "viewMode"],
  );
  if (
    row.adapter !== LOCAL_PROCESS_ADAPTER ||
    row.kind !== LOCAL_PROCESS_MANIFEST ||
    !Number.isSafeInteger(row.generation) ||
    (row.generation as number) < 1 ||
    typeof row.manifestDigest !== "string" ||
    !B3.test(row.manifestDigest) ||
    typeof row.token !== "string" ||
    !TOKEN.test(row.token)
  )
    throw new TypeError("local process manifest identity is invalid");
  if (row.viewMode !== undefined && row.viewMode !== "historical") {
    throw new TypeError("local process viewing mode is invalid");
  }
  if (
    !Array.isArray(row.ownedResourceIds) ||
    row.ownedResourceIds.some((id) => typeof id !== "string")
  ) {
    throw new TypeError("owned resource ids are invalid");
  }
  const endpoint = exactKeys(row.endpoint, ["host", "port"], "manifest.endpoint");
  if (
    endpoint.host !== "127.0.0.1" ||
    !Number.isInteger(endpoint.port) ||
    (endpoint.port as number) < 1 ||
    (endpoint.port as number) > 65_535
  )
    throw new TypeError("manifest endpoint is invalid");
  const resources = exactKeys(
    row.resources,
    ["applicationProcess", "httpSocket", "temporaryDirectory", "database", "schema", "container"],
    "manifest.resources",
  );
  const owned = (
    key: string,
    kind: string,
  ): { readonly kind: never; readonly resourceId: string } => {
    const resource = exactKeys(resources[key], ["kind", "resourceId"], `resources.${key}`);
    if (resource.kind !== kind) throw new TypeError(`resources.${key} kind is invalid`);
    return Object.freeze({
      kind: resource.kind as never,
      resourceId: ownString(resource.resourceId, `${key}.resourceId`),
    });
  };
  const absent = (key: string): { readonly kind: "absent" } => {
    const resource = exactKeys(resources[key], ["kind"], `resources.${key}`);
    if (resource.kind !== "absent") throw new TypeError(`resources.${key} must prove absence`);
    return Object.freeze({ kind: "absent" as const });
  };
  const managedDatabase =
    row.managedDatabase === undefined ? undefined : ownManagedDatabaseManifest(row.managedDatabase);
  const pglite = row.pglite === undefined ? undefined : ownBorrowedPgliteBinding(row.pglite);
  const sqlite = row.sqlite === undefined ? undefined : ownBorrowedSqliteBinding(row.sqlite);
  const databaseResource = (): LocalProcessDatabaseResource => {
    const raw = resources.database;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new TypeError("resources.database is invalid");
    }
    const kind = (raw as { readonly kind?: unknown }).kind;
    if (kind === "absent") return absent("database");
    if (kind === "borrowed-pglite") {
      if (pglite === undefined) throw new TypeError("resources.database has no PGlite binding");
      const resource = exactKeys(
        raw,
        [
          "kind",
          "projectInstanceId",
          "resourceManifestDigest",
          "incarnation",
          "workerManifestDigest",
        ],
        "resources.database",
      );
      if (
        resource.projectInstanceId !== pglite.binding.projectInstanceId ||
        resource.resourceManifestDigest !== pglite.resourceManifestDigest ||
        resource.incarnation !== pglite.binding.incarnation ||
        resource.workerManifestDigest !== pglite.binding.manifestDigest
      ) {
        throw new TypeError("resources.database differs from borrowed PGlite binding");
      }
      return Object.freeze({
        kind: "borrowed-pglite" as const,
        projectInstanceId: pglite.binding.projectInstanceId,
        resourceManifestDigest: pglite.resourceManifestDigest,
        incarnation: pglite.binding.incarnation,
        workerManifestDigest: pglite.binding.manifestDigest,
      });
    }
    if (kind === "borrowed-managed-postgres") {
      if (managedDatabase === undefined) {
        throw new TypeError("resources.database has no managed database binding");
      }
      const resource = exactKeys(
        raw,
        ["kind", "projectInstanceId", "resourceManifestDigest"],
        "resources.database",
      );
      if (
        resource.kind !== "borrowed-managed-postgres" ||
        resource.projectInstanceId !== managedDatabase.projectInstanceId ||
        resource.resourceManifestDigest !== managedDatabase.resourceManifestDigest
      ) {
        throw new TypeError("resources.database differs from managed database binding");
      }
      return Object.freeze({
        kind: "borrowed-managed-postgres" as const,
        projectInstanceId: managedDatabase.projectInstanceId,
        resourceManifestDigest: managedDatabase.resourceManifestDigest,
      });
    }
    if (kind === "borrowed-sqlite") {
      if (sqlite === undefined) throw new TypeError("resources.database has no SQLite binding");
      const resource = exactKeys(
        raw,
        ["kind", "projectInstanceId", "resourceManifestDigest"],
        "resources.database",
      );
      if (
        resource.projectInstanceId !== sqlite.projectInstanceId ||
        resource.resourceManifestDigest !== sqlite.resourceManifestDigest
      ) {
        throw new TypeError("resources.database differs from its SQLite binding");
      }
      return Object.freeze({
        kind: "borrowed-sqlite" as const,
        projectInstanceId: sqlite.projectInstanceId,
        resourceManifestDigest: sqlite.resourceManifestDigest,
      });
    }
    throw new TypeError("resources.database kind is invalid");
  };
  const database = databaseResource();
  const schemaResource = (): LocalProcessSchemaResource => {
    const raw = resources.schema;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new TypeError("resources.schema is invalid");
    }
    const kind = (raw as { readonly kind?: unknown }).kind;
    if (kind === "absent") return absent("schema");
    if (kind === "pglite-schema") {
      exactKeys(raw, ["kind"], "resources.schema");
      return Object.freeze({ kind: "pglite-schema" as const });
    }
    if (kind === "managed-postgres-schema") {
      exactKeys(raw, ["kind"], "resources.schema");
      return Object.freeze({ kind: "managed-postgres-schema" as const });
    }
    if (kind === "sqlite-schema") {
      exactKeys(raw, ["kind"], "resources.schema");
      return Object.freeze({ kind: "sqlite-schema" as const });
    }
    throw new TypeError("resources.schema kind is invalid");
  };
  const schema = schemaResource();
  const container = (() => {
    const raw = resources.container;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new TypeError("resources.container is invalid");
    }
    const kind = (raw as { readonly kind?: unknown }).kind;
    if (kind === "absent") return absent("container");
    const resource = exactKeys(raw, ["kind"], "resources.container");
    if (resource.kind !== "owned-by-managed-postgres-manifest") {
      throw new TypeError("resources.container kind is invalid");
    }
    return Object.freeze({ kind: "owned-by-managed-postgres-manifest" as const });
  })();
  const predecessor =
    row.predecessor === undefined
      ? undefined
      : (() => {
          const value = exactKeys(
            row.predecessor,
            ["publication", "artifactDigest"],
            "manifest.predecessor",
          );
          if (typeof value.artifactDigest !== "string" || !B3.test(value.artifactDigest)) {
            throw new TypeError("manifest predecessor artifact digest is invalid");
          }
          return Object.freeze({
            publication: ownPublication(value.publication),
            artifactDigest: value.artifactDigest as ProjectContentDigest,
          });
        })();
  const result = Object.freeze({
    adapter: LOCAL_PROCESS_ADAPTER,
    kind: LOCAL_PROCESS_MANIFEST,
    projectRoot: ownString(row.projectRoot, "manifest.projectRoot"),
    lease: ownLease(row.lease),
    generation: row.generation as number,
    publicationRef: ownString(row.publicationRef, "manifest.publicationRef"),
    acceptedVersionId: ownString(row.acceptedVersionId, "manifest.acceptedVersionId"),
    acceptedHead: ownHead(row.acceptedHead, "manifest.acceptedHead"),
    acceptedRevisionId: ownAcceptedRevisionId(
      row.acceptedRevisionId,
      "manifest.acceptedRevisionId",
    ),
    acceptedRecordId: ownAcceptedRecordId(row.acceptedRecordId, "manifest.acceptedRecordId"),
    ...(row.viewMode === undefined ? {} : { viewMode: "historical" as const }),
    manifestDigest: row.manifestDigest as string,
    ownedResourceIds: Object.freeze([...(row.ownedResourceIds as string[])]),
    token: row.token,
    endpoint: Object.freeze({ host: "127.0.0.1" as const, port: endpoint.port as number }),
    candidateDirectory: ownString(row.candidateDirectory, "manifest.candidateDirectory"),
    payloadPath: ownString(row.payloadPath, "manifest.payloadPath"),
    pidPath: ownString(row.pidPath, "manifest.pidPath"),
    launchOwnerPath: ownString(row.launchOwnerPath, "manifest.launchOwnerPath"),
    resources: Object.freeze({
      applicationProcess: owned(
        "applicationProcess",
        "owned-process",
      ) as LocalProcessResourceManifestV2["resources"]["applicationProcess"],
      httpSocket: owned(
        "httpSocket",
        "owned-loopback-socket",
      ) as LocalProcessResourceManifestV2["resources"]["httpSocket"],
      temporaryDirectory: owned(
        "temporaryDirectory",
        "owned-temporary-directory",
      ) as LocalProcessResourceManifestV2["resources"]["temporaryDirectory"],
      database,
      schema,
      container,
    }),
    ...(pglite === undefined ? {} : { pglite }),
    ...(sqlite === undefined ? {} : { sqlite }),
    ...(managedDatabase === undefined ? {} : { managedDatabase }),
    ...(predecessor === undefined ? {} : { predecessor }),
  }) satisfies LocalProcessResourceManifestV2;
  const { manifestDigest, ...projection } = result;
  if (canonicalDigest(manifestProjection(projection)) !== manifestDigest) {
    throw new TypeError("local process manifest digest does not re-derive");
  }
  const expectedCandidateName = localProcessCandidateName(result.generation, result.token);
  if (
    result.candidateDirectory !== join(dirname(result.candidateDirectory), expectedCandidateName) ||
    result.payloadPath !== join(result.candidateDirectory, "publication.json") ||
    result.pidPath !==
      join(dirname(result.candidateDirectory), `.host-${result.token}`, "process.json") ||
    result.launchOwnerPath !==
      join(dirname(result.candidateDirectory), `.host-${result.token}`, "launch-owner.json")
  ) {
    throw new TypeError("local process manifest paths do not re-derive from generation and token");
  }
  const expectedResources = localProcessResourceIds(result.generation, result.token);
  if (
    result.resources.applicationProcess.resourceId !== expectedResources.process ||
    result.resources.httpSocket.resourceId !== expectedResources.socket ||
    result.resources.temporaryDirectory.resourceId !== expectedResources.temporary
  ) {
    throw new TypeError(
      "local process manifest resource ids do not re-derive from generation and token",
    );
  }
  const borrowedPglite = result.resources.database.kind === "borrowed-pglite";
  const managed = result.resources.database.kind === "borrowed-managed-postgres";
  if (result.resources.database.kind === "borrowed-sqlite") {
    if (
      result.sqlite === undefined ||
      result.resources.schema.kind !== "sqlite-schema" ||
      result.resources.container.kind !== "absent" ||
      result.pglite !== undefined ||
      result.managedDatabase !== undefined
    ) {
      throw new TypeError("local process SQLite resource differs from its binding");
    }
  } else if (borrowedPglite) {
    if (
      result.pglite === undefined ||
      result.resources.schema.kind !== "pglite-schema" ||
      result.resources.container.kind !== "absent" ||
      result.managedDatabase !== undefined
    ) {
      throw new TypeError("local process PGlite resource differs from its borrowed binding");
    }
  } else if (managed) {
    if (
      result.managedDatabase === undefined ||
      result.resources.database.projectInstanceId !== result.managedDatabase.projectInstanceId ||
      result.resources.database.resourceManifestDigest !==
        result.managedDatabase.resourceManifestDigest ||
      result.resources.schema.kind !== "managed-postgres-schema" ||
      result.resources.container.kind !== "owned-by-managed-postgres-manifest"
    ) {
      throw new TypeError("local process managed Postgres resource differs from its binding");
    }
  } else if (
    result.resources.schema.kind !== "absent" ||
    result.resources.container.kind !== "absent" ||
    result.pglite !== undefined ||
    result.sqlite !== undefined ||
    result.managedDatabase !== undefined ||
    result.predecessor !== undefined
  ) {
    throw new TypeError("local process database resources must prove exact absence");
  }
  const exactResourceIds = [
    expectedResources.process,
    expectedResources.socket,
    expectedResources.temporary,
  ].sort();
  if (JSON.stringify([...result.ownedResourceIds].sort()) !== JSON.stringify(exactResourceIds)) {
    throw new TypeError("local process owned resource roster is not closed");
  }
  ownManifestedPgliteRuntime(result);
  if (deeplyFrozen(result)) OWNED_MANIFESTS.add(result);
  return result;
}
