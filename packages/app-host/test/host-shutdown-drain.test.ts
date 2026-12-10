import { cp, mkdtemp, rm } from "node:fs/promises";
import { createServer, connect, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { projectShape } from "@karst/db/shape";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { encodeToString, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";

import type { PgClient } from "../src/write-stage.js";
import { createApplicationDatabaseBindingCache } from "../src/application-database-binding";
import { releaseImageIdOfArtifact } from "../src/artifact-image";
import { FsArtifactStore } from "../src/artifact-store";
import type { VersionArtifact } from "../src/artifact";
import {
  ServerHost,
  applicationPhysicalDatabaseBinderForHost,
  applicationTransactionRunnerForHost,
  applicationWriteStageForHost,
} from "../src/host";
import type { HostConfig } from "../src/host";
import type { DatabasePort } from "../src/database-port";
import { ModuleExecutor } from "../src/module-executor";
import {
  createApplicationPhysicalDatabaseBinder,
  type ApplicationPhysicalDatabaseBinder,
  type ModuleApplicationPhysicalDatabaseBinder,
} from "../src/physical-database";
import { ServingState } from "../src/serving-state";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter";
import {
  QUERY_WIRE_PATH,
  type QueryRefreshFrame,
  type QueryRefreshWirePort,
} from "../src/query-wire";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import { nfArtifact } from "./fixtures/nf.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";
import {
  mintQueryWireIdentity,
  queryRefreshBody,
  queryWireArtifact,
  QUERY_WIRE_PINS,
  scriptedRefreshPort,
} from "./query-wire-support.js";

/**
 * #430 follow-up — disposal must be BOUNDED.
 *
 * `ServerHost.close()` awaited `server.close()`, which stops accepting new
 * connections and then waits for every established connection to end. Node 19+
 * drops IDLE keep-alives itself, so those are harmless — but a request that is
 * in flight and never completes (a stalled client, a half-sent body) keeps its
 * connection active and blocks disposal.
 *
 * Measured against the real tenant image before the fix: `docker stop` took
 * 0.202 s with no connection, 0.298 s with an idle keep-alive held, and
 * **6.220 s** with one in-flight request — a 30x delay against a container whose
 * SIGKILL grace is 10 s. An unbounded wait inside a bounded grace is a SIGKILL
 * waiting to happen, which is data loss dressed as a slow shutdown.
 *
 * The drain budget is injectable precisely so these tests are not themselves
 * timing-sensitive: they pin the SHAPE (bounded, and bounded BY the budget),
 * not a wall-clock constant that would flake on a loaded machine.
 */
const TENANT = "t-shutdown-drain";
const TOKEN = "shutdown-drain-token";
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
const EMPTY_COLLECTION_FACTS = projectShape([]).collectionFacts;
const EMPTY_SCHEMA_MODULE = "export {};\n";
const BUDGETS: HostConfig["budgets"] = {
  allocPerRequest: 20_000,
  residueDeadlineMs: 2_000,
};

const UNUSED_DATABASE_PORT: DatabasePort = Object.freeze({
  async transaction<T>(): Promise<T> {
    throw new Error("application transaction must not run in this lifecycle test");
  },
  async readSnapshot<T>(): Promise<T> {
    throw new Error("application snapshot must not run in this lifecycle test");
  },
  async previewSnapshot<T>(): Promise<T> {
    throw new Error("application snapshot must not run in this lifecycle test");
  },
  async readStatement(): Promise<never> {
    throw new Error("application read must not run in this lifecycle test");
  },
});

describe("ServerHost disposal drains within a bounded budget", () => {
  let root: string;
  const openHosts: ServerHost[] = [];
  const openSockets: Socket[] = [];
  const openDatabases: PostgresTestDatabase[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "host-shutdown-drain-"));
  });

  afterEach(async () => {
    for (const socket of openSockets.splice(0)) socket.destroy();
    for (const host of openHosts.splice(0)) await host.close().catch(() => {});
    for (const database of openDatabases.splice(0)) await database.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  });

  // Exercise the host's explicit prepared-image materializer without replacing
  // one durable store/version selection. Both images retain store-verified bytes.
  async function prepareReplacement(artifact: VersionArtifact) {
    const sourceRoot = await mkdtemp(join(root, "prepared-"));
    const source = new FsArtifactStore(sourceRoot);
    const image = await source.publish(artifact);
    await cp(
      join(sourceRoot, TENANT, artifact.v, "images", image),
      join(root, TENANT, artifact.v, "images", image),
      { recursive: true, force: false, errorOnExist: true },
    );
    return source.getImage(TENANT, artifact.v);
  }

  async function requestRecordDatabase(): Promise<{
    readonly database: PostgresTestDatabase;
    readonly port: DatabasePort;
    readonly pgClient: PgClient;
    readonly transactions: () => number;
    readonly rawQueries: () => number;
  }> {
    const database = await openPostgresTestDatabase();
    openDatabases.push(database);
    await database.exec(`
      create schema karst;
      create table karst.request_records (
        "requestId" text primary key,
        "tenantId" text not null,
        route text not null,
        v text not null,
        pins jsonb,
        meters jsonb,
        "substrateTxn" jsonb,
        outcome text not null,
        "argsHash" text not null,
        pin jsonb,
        capture text,
        tape jsonb,
        args jsonb
      );
    `);
    let transactionCount = 0;
    let rawQueryCount = 0;
    return {
      database,
      port: database.port({
        onTransaction: () => {
          transactionCount += 1;
        },
      }),
      pgClient: {
        async query(sql, params) {
          rawQueryCount += 1;
          return database.query(sql, params === undefined ? undefined : [...params]);
        },
      },
      transactions: () => transactionCount,
      rawQueries: () => rawQueryCount,
    };
  }

  async function makeHost(
    drainMs?: number,
    moduleDatabaseQuery?: HostConfig["moduleDatabaseQuery"],
    pgClientOverride?: PgClient,
    applicationDatabasePort?: DatabasePort,
    overrides: Partial<HostConfig> = {},
  ): Promise<ServerHost> {
    const host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      port: 0,
      pg: {
        host: "127.0.0.1",
        port: 5432,
        user: "test",
        password: "test",
        database: "test",
      },
      authToken: TOKEN,
      budgets: BUDGETS,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      ...(drainMs === undefined ? {} : { shutdownDrainMs: drainMs }),
      ...(moduleDatabaseQuery === undefined ? {} : { moduleDatabaseQuery }),
      ...(applicationDatabasePort === undefined ? {} : { applicationDatabasePort }),
      ...overrides,
    });
    openHosts.push(host);
    await host.listen();
    return host;
  }

  async function unusedLoopbackPort(): Promise<number> {
    const reservation = createServer();
    await new Promise<void>((resolve, reject) => {
      reservation.once("error", reject);
      reservation.listen(0, "127.0.0.1", resolve);
    });
    const address = reservation.address() as AddressInfo;
    await new Promise<void>((resolve, reject) => {
      reservation.close((error) => (error === undefined ? resolve() : reject(error)));
    });
    return address.port;
  }

  function anonymousProfile(port: number) {
    const origin = `http://127.0.0.1:${port}`;
    const checked = validateAnonymousPerimeterConfig(
      {
        localAppId: `local-app:${TENANT}`,
        bindAddress: "127.0.0.1",
        advertisedBaseUrl: origin,
        origin,
        cors: { kind: "none" },
        zeroVehicle: "none",
      },
      { tenantId: TENANT },
    );
    if ("refusal" in checked) throw new Error(checked.refusal.message);
    return checked.ok;
  }

  function deferredRefresh(): {
    readonly port: QueryRefreshWirePort;
    bind(next: QueryRefreshWirePort): void;
  } {
    let target: QueryRefreshWirePort | undefined;
    return {
      port: Object.freeze({
        lookup: (handle: string) => target?.lookup(handle),
        scanBinding: (handle: string) => target?.scanBinding(handle) ?? Promise.resolve(undefined),
        subscribeLive: (handle: string, publish: (event: QueryRefreshFrame) => boolean) =>
          target?.subscribeLive?.(handle, publish),
        unsubscribeLive: (handle: string, publish: (event: QueryRefreshFrame) => boolean) =>
          target?.unsubscribeLive?.(handle, publish),
      }),
      bind(next) {
        target = next;
      },
    };
  }

  async function makeQueryRefreshHost(
    drainMs: number,
    queryRefresh: QueryRefreshWirePort = deferredRefresh().port,
  ): Promise<{
    readonly host: ServerHost;
    readonly artifact: VersionArtifact;
  }> {
    const port = await unusedLoopbackPort();
    const host = await makeHost(drainMs, undefined, undefined, undefined, {
      port,
      artifactPins: QUERY_WIRE_PINS,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      anonymousPerimeter: anonymousProfile(port),
      anonymousPerimeterRecordSink: () => undefined,
      queryRefresh,
    });
    const artifact = await queryWireArtifact(TENANT);
    await new FsArtifactStore(root).publish(artifact);
    await host.activate(artifact.v);
    return { host, artifact };
  }

  /** A connection with headers begun and a body promised but never sent. */
  async function holdInFlightRequest(port: number): Promise<void> {
    const socket = connect(port, "127.0.0.1");
    openSockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("error", reject);
    });
    socket.write(
      `POST /${QUERY_WIRE_PATH} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        "Content-Length: 999\r\n\r\n" +
        '{"partial":',
    );
    // Let the server register the connection before disposal begins.
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  it("disposes promptly when nothing is in flight", async () => {
    const host = await makeHost(60_000);
    const started = Date.now();
    await host.close();
    // A 60s budget must be irrelevant with no connection to drain: if this is
    // slow, disposal is waiting on the budget rather than on real work.
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("constructs one canonical projection and binder per release image", () => {
    const project = vi.fn(projectShape);
    let bindCalls = 0;
    function bind(
      projection: ReturnType<typeof projectShape>,
      authority: Readonly<Record<string, string>>,
    ): ModuleApplicationPhysicalDatabaseBinder;
    function bind(projection: ReturnType<typeof projectShape>): ApplicationPhysicalDatabaseBinder;
    function bind(
      projection: ReturnType<typeof projectShape>,
      authority?: Readonly<Record<string, string>>,
    ): ApplicationPhysicalDatabaseBinder {
      bindCalls += 1;
      return authority === undefined
        ? createApplicationPhysicalDatabaseBinder(projection)
        : createApplicationPhysicalDatabaseBinder(projection, authority);
    }
    const bindings = createApplicationDatabaseBindingCache({ project, bind });
    const releaseImageId = `b3:${"a".repeat(64)}` as ReleaseImageId;
    const entities = [
      {
        stmt: "entity" as const,
        name: "Task",
        fields: { title: { type: { kind: "string" as const } } },
      },
    ];
    const serverTableEntities = Object.freeze({ "public.task": "Task" });

    const first = bindings.getOrCreate({
      releaseImageId,
      entities,
      serverTableEntities,
    });
    const second = bindings.getOrCreate({
      releaseImageId,
      entities: structuredClone(entities),
      serverTableEntities: Object.freeze({ ...serverTableEntities }),
    });

    expect(second).toBe(first);
    expect(bindings.get(releaseImageId)).toBe(first);
    expect(project).toHaveBeenCalledTimes(1);
    expect(project).toHaveBeenCalledWith(entities);
    expect(bindCalls).toBe(1);
    expect(first.projection).toBe(project.mock.results[0]?.value);
    expect(Object.isFrozen(first.projection)).toBe(true);
    expect(first.modulePackets?.serverTableEntities).toBe(serverTableEntities);
  });

  it("keeps a transaction binder but no packet authority when database reach is absent", () => {
    const bindings = createApplicationDatabaseBindingCache();
    const binding = bindings.getOrCreate({
      releaseImageId: `b3:${"b".repeat(64)}` as ReleaseImageId,
      entities: [],
      serverTableEntities: undefined,
    });

    expect(Object.isFrozen(binding.binder)).toBe(true);
    expect(binding.binder.moduleAuthority).toBeUndefined();
    expect(binding.modulePackets).toBeUndefined();
  });

  it("retires every serving image and artifact cache on close", async () => {
    const host = await makeHost(2_000, undefined, undefined, UNUSED_DATABASE_PORT);
    const artifact: VersionArtifact = {
      v: "shutdown-live-v1",
      tenantId: TENANT,
      emitterAbi: TEST_EMITTER_ABI,
      routes: [],
      residue: [],
      nfProto: new Uint8Array(),
    };
    expect(artifact.serverTableEntities).toBeUndefined();
    const store = new FsArtifactStore(root);
    await store.publish(artifact);
    const releaseImageId = await store.imageOf(TENANT, artifact.v);
    await host.activate(artifact.v);
    expect(host.livePinSet().current).toBe(artifact.v);
    expect(applicationPhysicalDatabaseBinderForHost(host, releaseImageId)).toBeDefined();
    expect(applicationTransactionRunnerForHost(host, releaseImageId)).toBeDefined();

    await host.close();
    expect(applicationPhysicalDatabaseBinderForHost(host, releaseImageId)).toBeUndefined();
    expect(applicationTransactionRunnerForHost(host, releaseImageId)).toBeUndefined();
    expect(host.livePinSet()).toEqual({ current: null, draining: [], policy: [] });
    expect(host.heldVersionArtifacts()).toEqual([]);
    expect(host.currentVersionArtifact()).toBeNull();
  });

  it("evicts the host cache when close-time module disposal fails", async () => {
    const host = await makeHost(2_000, undefined, undefined, UNUSED_DATABASE_PORT);
    const artifact: VersionArtifact = {
      v: "shutdown-disposal-failure",
      tenantId: TENANT,
      emitterAbi: TEST_EMITTER_ABI,
      routes: [],
      residue: [],
      nfProto: new Uint8Array(),
    };
    const store = new FsArtifactStore(root);
    await store.publish(artifact);
    const releaseImageId = await store.imageOf(TENANT, artifact.v);
    await host.activate(artifact.v);
    expect(applicationPhysicalDatabaseBinderForHost(host, releaseImageId)).toBeDefined();
    expect(applicationTransactionRunnerForHost(host, releaseImageId)).toBeDefined();

    const dispose = vi
      .spyOn(ModuleExecutor.prototype, "disposeVersion")
      .mockRejectedValueOnce(new Error("injected disposal failure"));
    try {
      await expect(host.close()).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });
      expect(applicationPhysicalDatabaseBinderForHost(host, releaseImageId)).toBeUndefined();
      expect(applicationTransactionRunnerForHost(host, releaseImageId)).toBeUndefined();
    } finally {
      dispose.mockRestore();
    }
  });

  it("keeps the prior pin policy when interpreted preparation rejects", async () => {
    const host = await makeHost(2_000);
    const source = (init: string) => `"use server";
let calls = ${init};
export function count() { calls += 1; return calls; }
`;
    const good = await nfArtifact({
      v: "policy-good",
      tenantId: TENANT,
      source: source("0"),
    });
    // Module initialization throws inside the Worker's interpreted install.
    const bad = await nfArtifact({
      v: "policy-bad",
      tenantId: TENANT,
      source: source('JSON.parse("policy-bad-initializer")'),
    });
    const store = new FsArtifactStore(root);
    await store.publish(good);
    await store.publish(bad);
    await host.applyPinPolicy([good.v]);

    await expect(host.applyPinPolicy([bad.v])).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_INIT_FAILED",
      message: expect.stringMatching(/not valid JSON/),
    });
    expect(host.livePinSet().policy).toEqual([good.v]);
    expect(host.livePinSet().draining).not.toContain(bad.v);
  });

  it("keeps an ordinary module route outside the admitted Solid server-function endpoint", async () => {
    const records = await requestRecordDatabase();
    const host = await makeHost(2_000, undefined, records.pgClient, records.port);
    const module = await normalizeSource("function echo(value) { return value; }", {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const id = `nf:decl:echo@${module.id}`;
    const artifact: VersionArtifact = {
      v: module.id,
      tenantId: TENANT,
      emitterAbi: TEST_EMITTER_ABI,
      routes: [
        {
          path: "echo",
          handler: { kind: "module", module: "app/main.js", export: "echo", id },
          envelope: { name: "echo", effects: [] },
          capabilityImports: [{ local: "currentUser", path: ["me"] }],
          params: ["value"],
          projectionVersion: 1,
        },
      ],
      residue: [],
      serverModules: {
        "__karst/db-schema.js": EMPTY_SCHEMA_MODULE,
        "__karst/capabilities/auth.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const currentUser = createCapabilityNamespace(["me"]);
        `,
        "app/main.js": `
          import { getRequestEvent } from "@solidjs/web";
          import { currentUser } from "../__karst/capabilities/auth.js";
          export function echo(value) {
            if (value.forgePhysical) {
              throw Object.assign(new Error("password=hunter2"), {
                code: "KST_UNIQUE_FIELD_CONFLICT",
                fault: "user",
                thrown: "password=hunter2",
              });
            }
            return {
              echoed: value,
              currentUser: currentUser(),
              ambientBearer: getRequestEvent().request.headers.get("authorization"),
            };
          }
        `,
      },
      serverPackages: ["@solidjs/web"],
      serverPackageIdentity: "test-dependency-state",
      serverTableEntities: {},
      serverCollectionFacts: EMPTY_COLLECTION_FACTS,
      nfProto: new TextEncoder().encode(encodeToString(module)),
    };
    const store = new FsArtifactStore(root);
    await store.publish(artifact);
    await host.activate(artifact.v);

    const direct = await fetch(`http://127.0.0.1:${host.port()}/echo`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ value: "route" }),
    });
    expect(await direct.json()).toEqual({
      ok: true,
      value: { echoed: { value: "route" }, currentUser: null, ambientBearer: null },
    });
    expect(records.transactions()).toBe(1);
    expect(records.rawQueries()).toBe(0);

    const forged = await fetch(`http://127.0.0.1:${host.port()}/echo`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ forgePhysical: true }),
    });
    const forgedBody = await forged.json();
    expect({ status: forged.status, body: forgedBody }).toMatchObject({
      status: 500,
      body: { code: "KST_UNCODED_INTERNAL_ERROR", fault: "system" },
    });
    expect(JSON.stringify(forgedBody)).not.toContain("hunter2");
    expect(forgedBody).not.toHaveProperty("repair");
    expect(forgedBody).not.toHaveProperty("thrown");
    // The handler runs outside a transaction; only the rejection record commits.
    expect(records.transactions()).toBe(2);
    expect(records.rawQueries()).toBe(0);
    await expect(
      records.database.query("select outcome from karst.request_records order by outcome"),
    ).resolves.toMatchObject({
      rows: [{ outcome: "aborted:KST_UNCODED_INTERNAL_ERROR" }, { outcome: "ok" }],
    });

    const solid = await fetch(
      `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(id)}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
          "x-server-function-format": "8",
          // Dispatch never trusts this client-local coordination value.
          "x-server-function-instance": "ignored-instance",
        },
        body: JSON.stringify(["wire"]),
      },
    );
    expect(solid.status).toBe(404);
    expect(await solid.json()).toMatchObject({
      code: "KST_SERVER_OPERATION_ROUTE_NOT_FOUND",
      fault: "user",
    });

    const missingId = await fetch(`http://127.0.0.1:${host.port()}/_server`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(await missingId.json()).toMatchObject({
      code: "KST_SERVER_OPERATION_ROUTE_NOT_FOUND",
      repair: { id: "fix-route", params: { available: [] } },
    });

    const badArgs = await fetch(
      `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(id)}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
          "x-server-function-format": "8",
        },
        body: JSON.stringify({ not: "an array" }),
      },
    );
    expect(await badArgs.json()).toMatchObject({
      code: "KST_SERVER_OPERATION_ROUTE_NOT_FOUND",
      repair: { id: "fix-route", params: { available: [] } },
    });
  }, 30_000);

  it("activates a separately prepared same-v image without stale module bytes or durable repoint", async () => {
    const records = await requestRecordDatabase();
    const host = await makeHost(2_000, undefined, records.pgClient, records.port);
    const module = await normalizeSource("function value() { return null; }", {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const id = `nf:decl:value@${module.id}`;
    const artifact = (label: string): VersionArtifact => ({
      v: module.id,
      tenantId: TENANT,
      emitterAbi: TEST_EMITTER_ABI,
      routes: [
        {
          path: "value",
          handler: { kind: "module", module: "app/main.js", export: "value", id },
          envelope: { name: "value", effects: [] },
          params: [],
          projectionVersion: 1,
        },
      ],
      residue: [],
      serverModules: {
        "__karst/db-schema.js": EMPTY_SCHEMA_MODULE,
        "app/main.js": `export function value() { return ${JSON.stringify(label)}; }`,
      },
      serverPackages: [],
      serverTableEntities: {},
      serverCollectionFacts: EMPTY_COLLECTION_FACTS,
      entities: [],
      nfProto: new TextEncoder().encode(encodeToString(module)),
    });
    const store = new FsArtifactStore(root);
    const a = artifact("A");
    await store.publish(a);
    const imageA = await store.imageOf(TENANT, a.v);
    await host.activate(a.v);
    const binderA = applicationPhysicalDatabaseBinderForHost(host, imageA);
    const writerA = applicationWriteStageForHost(host, imageA);
    const runnerA = applicationTransactionRunnerForHost(host, imageA);
    expect(binderA).toBeDefined();
    expect(writerA).toBeDefined();
    expect(runnerA).toBeDefined();
    expect(Object.isFrozen(binderA)).toBe(true);
    const invoke = () =>
      fetch(`http://127.0.0.1:${host.port()}/value`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
        },
        body: "{}",
      }).then((response) => response.json());
    await expect(invoke()).resolves.toEqual({ ok: true, value: "A" });
    expect(records.transactions()).toBe(1);
    expect(records.rawQueries()).toBe(0);
    await host.activate(a.v);
    expect(applicationPhysicalDatabaseBinderForHost(host, imageA)).toBe(binderA);
    expect(applicationWriteStageForHost(host, imageA)).toBe(writerA);
    expect(applicationTransactionRunnerForHost(host, imageA)).toBe(runnerA);

    const b = artifact("B");
    await expect(store.publish(b)).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
    });
    const preparedB = await prepareReplacement(b);
    const imageB = preparedB.releaseImageId;
    expect(imageB).not.toBe(imageA);
    await host.activate(a.v, preparedB);
    const binderB = applicationPhysicalDatabaseBinderForHost(host, imageB);
    expect(applicationPhysicalDatabaseBinderForHost(host, imageA)).toBeUndefined();
    expect(applicationWriteStageForHost(host, imageA)).toBeUndefined();
    expect(applicationTransactionRunnerForHost(host, imageA)).toBeUndefined();
    expect(binderB).toBeDefined();
    expect(binderB).not.toBe(binderA);
    expect(applicationWriteStageForHost(host, imageB)).toBeDefined();
    expect(applicationWriteStageForHost(host, imageB)).not.toBe(writerA);
    expect(applicationTransactionRunnerForHost(host, imageB)).toBeDefined();
    expect(applicationTransactionRunnerForHost(host, imageB)).not.toBe(runnerA);
    await expect(invoke()).resolves.toEqual({ ok: true, value: "B" });
    expect(await store.imageOf(TENANT, a.v)).toBe(imageA);
    expect(records.transactions()).toBe(2);
    expect(records.rawQueries()).toBe(0);
  });

  it("evicts a retired image binding before fallible module disposal", async () => {
    const host = await makeHost(2_000, undefined, undefined, UNUSED_DATABASE_PORT);
    const artifact = (label: string): VersionArtifact => ({
      v: "same-logical-version",
      tenantId: TENANT,
      emitterAbi: TEST_EMITTER_ABI,
      routes: [],
      residue: [],
      entities: [
        {
          stmt: "entity",
          name: `Entity${label}`,
          fields: { value: { type: { kind: "string" } } },
        },
      ],
      nfProto: new Uint8Array(),
    });
    const store = new FsArtifactStore(root);
    await store.publish(artifact("A"));
    const imageA = await store.imageOf(TENANT, "same-logical-version");
    await host.activate("same-logical-version");
    expect(applicationPhysicalDatabaseBinderForHost(host, imageA)).toBeDefined();
    expect(applicationTransactionRunnerForHost(host, imageA)).toBeDefined();

    const preparedB = await prepareReplacement(artifact("B"));
    const imageB = preparedB.releaseImageId;
    const originalDispose = ModuleExecutor.prototype.disposeVersion;
    const dispose = vi
      .spyOn(ModuleExecutor.prototype, "disposeVersion")
      .mockImplementation(async function (this: ModuleExecutor, releaseImageId) {
        if (releaseImageId === imageA) throw new Error("injected retired disposal failure");
        return originalDispose.call(this, releaseImageId);
      });
    try {
      await expect(host.activate("same-logical-version", preparedB)).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
      });
      expect(applicationPhysicalDatabaseBinderForHost(host, imageA)).toBeUndefined();
      expect(applicationTransactionRunnerForHost(host, imageA)).toBeUndefined();
      expect(applicationPhysicalDatabaseBinderForHost(host, imageB)).toBeDefined();
      expect(applicationTransactionRunnerForHost(host, imageB)).toBeDefined();
    } finally {
      dispose.mockRestore();
    }
  });

  it("preserves a serving machine-stop repair instead of reporting no active version", async () => {
    const host = await makeHost(2_000);
    const original = ServingState.prototype.pin;
    ServingState.prototype.pin = function () {
      throw Object.assign(new Error("serving machine stopped"), {
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        fault: "system",
        repair: {
          id: "republish-version",
          params: { version: "v-broken", reason: "worker-crashed" },
        },
      });
    };
    try {
      const response = await fetch(`http://127.0.0.1:${host.port()}/value`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        repair: {
          id: "republish-version",
          params: { version: "v-broken", reason: "worker-crashed" },
        },
      });
    } finally {
      ServingState.prototype.pin = original;
    }
  });

  it("does not wait forever on a request that never completes", async () => {
    const { host } = await makeQueryRefreshHost(100);
    await holdInFlightRequest(host.port());

    const started = Date.now();
    await host.close();
    const elapsed = Date.now() - started;

    // Bounded BY THE BUDGET, not by a wall-clock guess. Before the fix this
    // waited on the stalled request instead, and only ended when something else
    // tore the socket down.
    expect(elapsed).toBeLessThan(2_000);
  });

  it("honours the budget it was given rather than a hard-coded constant", async () => {
    const { host } = await makeQueryRefreshHost(1_500);
    await holdInFlightRequest(host.port());

    const started = Date.now();
    await host.close();
    const elapsed = Date.now() - started;

    // Proves the force-close is what ends it: a larger budget must delay
    // disposal measurably. If disposal ignored the budget entirely, this would
    // return as fast as the 100ms case and the assertion would not bite.
    expect(elapsed).toBeGreaterThanOrEqual(1_000);
    expect(elapsed).toBeLessThan(6_000);
  });

  it("force-closes an open /_server/query-refresh stream through closeAllConnections", async () => {
    const deferred = deferredRefresh();
    const { host, artifact } = await makeQueryRefreshHost(100, deferred.port);
    const session = host.anonymousSessionIncarnation();
    if (session === undefined) throw new Error("anonymous session missing");
    const scripted = scriptedRefreshPort({
      identity: mintQueryWireIdentity({
        sessionId: session.sessionId,
        sessionIncarnation: session.incarnation,
        releaseImageId: await releaseImageIdOfArtifact(artifact),
      }),
    });
    deferred.bind(scripted.port);

    const response = await fetch(`http://127.0.0.1:${host.port()}/${QUERY_WIRE_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(queryRefreshBody(scripted.record.handle)),
    });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("query refresh response had no body");
    const decoder = new TextDecoder();
    let pending = "";
    let frame: unknown;
    for (;;) {
      const chunk = await reader.read();
      pending += decoder.decode(chunk.value ?? new Uint8Array(), {
        stream: !chunk.done,
      });
      const newline = pending.indexOf("\n");
      if (newline !== -1) {
        frame = JSON.parse(pending.slice(0, newline));
        break;
      }
      if (chunk.done) throw new Error("query refresh ended before a frame");
    }
    expect(frame).toEqual({ index: 0, event: { type: "ready", generation: 1 } });

    const started = Date.now();
    await host.close();
    expect(Date.now() - started).toBeLessThan(2_000);

    const leftover = await reader.read().then(
      (chunk) => chunk,
      (error: unknown) => error,
    );
    expect(
      leftover instanceof Error ||
        (typeof leftover === "object" &&
          leftover !== null &&
          "done" in leftover &&
          leftover.done === true),
    ).toBe(true);
  });
});
