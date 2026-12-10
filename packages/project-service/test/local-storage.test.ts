import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  contentHashOf,
  LEDGER_SQL,
  SQLITE_STORAGE_STATEMENTS,
  verifyGrant,
  selectObjectByHash,
  storageStatementReadClient,
  type StorageTxn,
  type ContentHash,
} from "../../app-host/src/storage/index.js";
import type { DatabasePort } from "../../app-host/src/database-port.js";
import { openSqliteDatabaseSource } from "../../app-host/src/sqlite-database.js";
import { SQLITE_BOOT_DDL } from "../../app-host/src/sqlite-boot-ddl.js";
import { FsArtifactStore } from "../../app-host/src/artifact-store.js";
import type { VersionArtifact } from "../../app-host/src/artifact.js";
import {
  nativeModuleFields,
  nativeModuleProjection,
} from "../../app-host/test/fixtures/native-module.js";
import { TEST_EMITTER_ABI } from "../../app-host/test/fixtures/test-emitter-abi.js";
import type { ReleaseImageId } from "@karst/atlas";
import { applyKarstMetadataTables } from "../../app-host/test/fixtures/application-database-port.js";
import { ServerHost } from "../../app-host/src/host.js";
import {
  LOCAL_STORAGE_QUOTA,
  localStorageConfiguration,
} from "../../app-host/src/local-storage.js";
import { mintStorageGrant } from "../../app-host/src/storage-grant-policy.js";
import { createApplicationDatabaseBindingCache } from "../../app-host/src/application-database-binding.js";
import { createApplicationTransactionRunner } from "../../app-host/src/application-transaction.js";
import { connectBorrowedPGlite, startPGliteWorkerServer } from "../src/pglite-transport.js";
import { LOCAL_PROJECT_DEPLOYMENT, localProjectDeployment } from "../src/local-deployment.js";
import type { KarstConfiguration } from "../src/definition.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);

test("local storage signing survives restart; corrupt material refuses without replacement", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-storage-keys-"));
  try {
    const [first, second] = await Promise.all([
      localStorageConfiguration(root),
      localStorageConfiguration(root),
    ]);
    expect(first.storageEnabled).toBe(true);
    expect(first.storageSigning!.secret).toBe(second.storageSigning!.secret);
    expect(await first.storageSigning!.store.allJwks()).toEqual(
      await second.storageSigning!.store.allJwks(),
    );
    const path = join(root, ".karst/storage/signing.json");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    await writeFile(path, "broken");
    await expect(localStorageConfiguration(root)).rejects.toMatchObject({
      code: "KST_STORAGE_PROVIDER_INCONSISTENT",
      fault: "system",
      repair: { id: "report-system-fault" },
    });
    expect(await readFile(path, "utf8")).toBe("broken");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

type LocalDatabase = {
  readonly port: DatabasePort;
  readonly hostPort: DatabasePort;
  readonly close: () => Promise<void> | void;
};

/** The database as a host's boot opens it: a borrowed PGlite worker, or a SQLite file. */
const OPEN_LOCAL_DATABASE = {
  async pglite(root: string): Promise<LocalDatabase> {
    const suffix = globalThis.crypto.randomUUID().replaceAll("-", "");
    const binding = {
      revision: 1 as const,
      projectInstanceId: `local-app:${suffix}`,
      incarnation: "1",
      token: suffix,
      manifestDigest: `b3:${suffix}` as const,
    };
    const socketPath = join(root, "pglite.sock");
    const server = await startPGliteWorkerServer({
      dataDir: join(root, "data"),
      socketPath,
      binding,
    });
    const borrowed = await connectBorrowedPGlite({ socketPath, binding });
    return {
      port: borrowed.port,
      hostPort: borrowed.hostPort,
      close: async () => {
        await borrowed.close();
        await server.close();
      },
    };
  },
  async sqlite(root: string): Promise<LocalDatabase> {
    const source = await openSqliteDatabaseSource({
      projectInstanceId: "test-project",
      path: join(root, "database.sqlite"),
      bootDdl: SQLITE_BOOT_DDL,
    });
    return { port: source.port, hostPort: source.hostPort, close: () => source.close() };
  },
} as const;

type LocalEngine = keyof typeof OPEN_LOCAL_DATABASE;

const QUOTA_TABLE: Readonly<Record<LocalEngine, string>> = {
  pglite: "karst.storage_quota",
  sqlite: "karst_storage_quota",
};

const SELECT_OBJECT_BY_HASH: Readonly<Record<LocalEngine, string>> = {
  pglite: LEDGER_SQL.selectObjectByHash,
  sqlite: SQLITE_STORAGE_STATEMENTS.ledger.selectObjectByHash,
};

/** A host on a real local database, wired as the project-service child wires it. */
async function withLocalStorageHost(
  engine: LocalEngine,
  run: (local: {
    readonly host: ServerHost;
    readonly origin: string;
    readonly root: string;
    readonly database: LocalDatabase;
    readonly read: StorageTxn;
    readonly grant: (policy: { accept: string; maxBytes: number }) => Promise<string>;
  }) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "karst-local-storage-"));
  const database = await OPEN_LOCAL_DATABASE[engine](root);
  // A copy, because the client is frozen and a test spies on its `query`.
  const read: StorageTxn = { ...storageStatementReadClient(database.hostPort) };
  const storage = await localStorageConfiguration(root);
  const host = new ServerHost({
    tenantId: "local",
    artifactRoot: root,
    port: 0,
    pg: { host: "127.0.0.1", port: 1, user: "absent", password: "absent", database: "absent" },
    authToken: "perimeter",
    budgets: { allocPerRequest: 10000, residueDeadlineMs: 5000 },
    ...storage,
    applicationDatabasePort: database.port,
    storageDatabase: database.hostPort,
    storageReadClient: read,
  });
  try {
    await host.listen();
    await run({
      host,
      origin: `http://127.0.0.1:${host.port()}`,
      root,
      database,
      read,
      // Server code mints grants (`Storage.grantUpload`); use the same chokepoint and local signing material.
      grant: async (policy) =>
        (
          await mintStorageGrant({
            tenantId: "local",
            principal: null,
            policy,
            quota: storage.storageQuota!,
            nowMs: Date.now(),
            jti: globalThis.crypto.randomUUID(),
            rows: await storage.storageSigning!.store.allJwks(),
            secret: storage.storageSigning!.secret,
          })
        ).token,
    });
  } finally {
    await host.close();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
}

describe.each(["pglite", "sqlite"] as const)("local storage on %s", (engine) => {
  test("uploads, reads by token and shares application transaction metadata", async () => {
    await withLocalStorageHost(engine, async ({ origin, root, database: local, read, grant }) => {
      const token = await grant({ accept: "image/png", maxBytes: 1000 });
      const reopened = await localStorageConfiguration(root);
      await expect(
        verifyGrant(token, await reopened.storageSigning!.store.allJwks(), {
          tenant: "local",
          principal: null,
          nowMs: Date.now(),
        }),
      ).resolves.toMatchObject({ principal: null });
      const upload = await fetch(`${origin}/storage`, {
        method: "POST",
        headers: { "content-type": "image/png", "x-karst-grant": token },
        body: png,
      });
      const uploaded = await upload.json();
      expect(upload.status, JSON.stringify(uploaded)).toBe(200);
      const hash = uploaded.value.ref as ContentHash;
      expect((await fetch(`${origin}/storage/${hash}`)).status).toBe(403);
      const download = await fetch(`${origin}/storage/${hash}`, {
        headers: { "x-karst-grant": token },
      });
      expect(download.status).toBe(200);
      expect(new Uint8Array(await download.arrayBuffer())).toEqual(png);
      expect((await selectObjectByHash(read, hash))?.uploaderPrincipal).toBeNull();
      const image = `b3:${"a".repeat(32)}` as ReleaseImageId;
      const database = createApplicationDatabaseBindingCache().getOrCreate({
        releaseImageId: image,
        entities: [],
        serverTableEntities: undefined,
      });
      const runner = createApplicationTransactionRunner(local.port, database.binder);
      await runner.transaction(async (transaction) => {
        expect(await transaction.storage.lookupObject(hash)).toMatchObject({
          hash,
          sizeBytes: 16n,
          uploaderPrincipal: null,
        });
      });
    });
  }, 30_000);

  test("an upload at the local file limit, 10 MB, round-trips byte for byte", async () => {
    // A phone photo is several MB.
    expect(LOCAL_STORAGE_QUOTA.maxFileBytes).toBe(10_000_000);
    await withLocalStorageHost(engine, async ({ origin, grant }) => {
      const body = new Uint8Array(LOCAL_STORAGE_QUOTA.maxFileBytes);
      globalThis.crypto.getRandomValues(body.subarray(0, 65536));
      for (let index = 65536; index < body.length; index += 1) body[index] = index % 251;
      body.set(png);
      const token = await grant({
        accept: "image/png",
        maxBytes: LOCAL_STORAGE_QUOTA.maxFileBytes,
      });
      const upload = await fetch(`${origin}/storage`, {
        method: "POST",
        headers: { "content-type": "image/png", "x-karst-grant": token },
        body,
      });
      const uploaded = await upload.json();
      expect(upload.status, JSON.stringify(uploaded)).toBe(200);
      expect(uploaded.value.sizeBytes).toBe(body.length);
      const download = await fetch(`${origin}/storage/${uploaded.value.ref}`, {
        headers: { "x-karst-grant": token },
      });
      expect(download.status).toBe(200);
      expect(Buffer.compare(new Uint8Array(await download.arrayBuffer()), body)).toBe(0);
    });
  }, 30_000);

  test("a failed upload keeps its jti burn and leaves no object behind", async () => {
    await withLocalStorageHost(engine, async ({ origin, database, read, grant }) => {
      const setQuotaBytes = (totalBytes: bigint) =>
        database.hostPort.transaction((session) =>
          session.execute({
            sql: `update ${QUOTA_TABLE[engine]} set "totalBytes" = $1`,
            params: [totalBytes],
            result: "affected-rows",
          }),
        );
      const token = await grant({ accept: "image/png", maxBytes: 1000 });
      const send = () =>
        fetch(`${origin}/storage`, {
          method: "POST",
          headers: { "content-type": "image/png", "x-karst-grant": token },
          body: png,
        });
      await setQuotaBytes(BigInt(LOCAL_STORAGE_QUOTA.maxBytes));
      const refused = await send();
      expect(refused.status).toBe(413);
      const hash = contentHashOf(png);
      expect(await selectObjectByHash(read, hash)).toBeNull();

      await setQuotaBytes(0n);
      const replayed = await send();
      expect(replayed.status).toBe(401);
      expect(await replayed.json()).toMatchObject({ reason: "replayed-jti" });
    });
  }, 30_000);
});

const METADATA_MODULE = `
  import { Storage } from "./__karst/capabilities/storage.js";
  export async function metadata(args) {
    return await Storage.metadata(args.ref);
  }
`;
const METADATA_ARTIFACT: VersionArtifact = {
  v: "local-storage-metadata-v1",
  tenantId: "local",
  emitterAbi: TEST_EMITTER_ABI,
  routes: [
    {
      path: "metadata",
      handler: { kind: "module", module: "module.js", export: "metadata", id: "metadata" },
      envelope: {
        name: "metadata",
        effects: [{ kind: "reads", subject: "storage", tier: "entity" }],
      },
      capabilityImports: [{ local: "Storage", path: ["storage"] }],
      ...nativeModuleProjection(["args"]),
    },
  ],
  ...nativeModuleFields(METADATA_MODULE, ["metadata"], "module.js", [], {
    "__karst/capabilities/storage.js":
      'import { createCapabilityNamespace } from "../runtime.js";\nexport const Storage = createCapabilityNamespace(["storage"]);\n',
  }),
  nfProto: new Uint8Array(),
};

/**
 * If a capability call inherited the async context of a Worker created inside a port transaction,
 * a no-database route's storage read would refuse `nested-transaction`. Capability calls arrive
 * on the transferred control port, whose handlers do not inherit it.
 */
test.each(["outside", "inside"] as const)(
  "Storage.metadata in a no-database route reads on PGlite when the Worker first loaded %s a transaction",
  async (load) => {
    await withLocalStorageHost("pglite", async ({ host, origin, root, database, read, grant }) => {
      // The route's request record needs the metadata tables.
      await applyKarstMetadataTables(database.hostPort);
      await new FsArtifactStore(root).publish(METADATA_ARTIFACT);
      const receipt =
        load === "inside"
          ? await database.hostPort.transaction(() => host.activate(METADATA_ARTIFACT.v))
          : await host.activate(METADATA_ARTIFACT.v);
      expect(receipt.execution.kind).toBe("created");

      const upload = await fetch(`${origin}/storage`, {
        method: "POST",
        headers: {
          "content-type": "image/png",
          "x-karst-grant": await grant({ accept: "image/png", maxBytes: 1000 }),
        },
        body: png,
      });
      const uploaded = await upload.json();
      expect(upload.status, JSON.stringify(uploaded)).toBe(200);

      const reads = vi.spyOn(read, "query");
      const response = await fetch(`${origin}/metadata`, {
        method: "POST",
        headers: { authorization: "Bearer perimeter", "content-type": "application/json" },
        body: JSON.stringify({ ref: uploaded.value.ref }),
      });
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      expect(body.value).toMatchObject({ size: png.length, state: "pending" });
      expect(reads.mock.calls.map(([sql]) => sql)).toEqual([SELECT_OBJECT_BY_HASH.pglite]);
    });
  },
  30_000,
);

test("local authoring guidance advertises the storage capability it serves", () => {
  expect(LOCAL_PROJECT_DEPLOYMENT).toMatchObject({ authEnabled: false, storageEnabled: true });
  expect(createProjectCatalogServing().guidanceServing.topicNames).toContain("storage");
});

test("the agent is taught end-user auth exactly when auth is enabled", () => {
  const configured = (auth?: KarstConfiguration["auth"]) =>
    ({ ...(auth === undefined ? {} : { auth }) }) as KarstConfiguration;
  expect(localProjectDeployment(configured())).toBe(LOCAL_PROJECT_DEPLOYMENT);
  expect(localProjectDeployment(configured({ enabled: false, signup: "open" }))).toBe(
    LOCAL_PROJECT_DEPLOYMENT,
  );
  const on = localProjectDeployment(configured({ enabled: true }));
  expect(on).toEqual({ authEnabled: true, storageEnabled: true, authSignup: "invite" });
  expect(localProjectDeployment(configured({ enabled: true, signup: "open" })).authSignup).toBe(
    "open",
  );
  const served = createProjectCatalogServing({ deployment: on }).servingProjection;
  expect(served.posture).toEqual(on);
  expect(createProjectCatalogServing().servingProjection.posture).toEqual(LOCAL_PROJECT_DEPLOYMENT);
});
