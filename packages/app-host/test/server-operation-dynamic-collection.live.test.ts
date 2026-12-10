import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createHttpInvocationTransport,
  createHttpQueryRefreshTransport,
  type QueryRefreshEvent,
} from "@karst/client-runtime";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { mintInvocationId } from "@karst/server-operation/host";
import { renderKarstMetadataDdl } from "@karst/db/shape";
import {
  admitWorkerDatabasePacketArgs,
  moduleDatabaseCapabilityCall,
} from "../src/module-database.js";
import { expect, test } from "vitest";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { createPgDatabasePort } from "../src/database-port.js";
import { querySnapshotAttemptForHost, ServerHost } from "../src/host.js";
import { QUERY_REFRESH_BINDING_HEADER } from "../src/query-snapshot-producer.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";

test("dynamic collection names keep selected packet authority", async () => {
  const tenantId = `dynamic-db-${globalThis.crypto.randomUUID()}`;
  const database = await openPostgresTestDatabase();
  const root = await mkdtemp(join(tmpdir(), "dynamic-db-live-"));
  let host: ServerHost | undefined;
  const table = "locations";
  try {
    await database.exec(renderKarstMetadataDdl());
    await database.exec(INVOCATION_JOURNAL_DDL);
    const pins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
    for (const [name, fields] of Object.entries({
      locations: "name text",
      rooms: '"locationId" text, name text, capacity double precision',
      equipment: '"locationId" text, name text, available double precision',
      members: "name text, email text",
      bookings:
        '"memberId" text, "roomId" text, title text, start timestamptz, "end" timestamptz, status text, "seriesId" text, "occurrenceKey" text, exception boolean',
      booking_equipment: '"bookingId" text, "equipmentId" text, quantity double precision',
      booking_history: '"bookingId" text, action text, detail text, "createdAt" timestamptz',
    }))
      await database.exec(`create table public."${name}" (id uuid primary key, ${fields})`);
    const project = await deriveProject(
      await Promise.all(
        ["schema", "operations", "App"].map(async (name) => ({
          path: `src/${name}.tsx`,
          source: await readFile(
            new URL(`./fixtures/dynamic-collection-booking/${name}.tsx.txt`, import.meta.url),
            "utf8",
          ),
        })),
      ),
      // Analysis on: the route envelopes below are the derived ones.
      { routing: undefined, artifactPins: pins, effectsAnalysis: true },
    );
    const data = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness!,
        generatedRootEntrySlot: "src/App.tsx#App",
      }),
      routerActions: project.nativeRouterActions!,
    });
    const artifact = await buildAcceptedProjectArtifact({
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      project,
      tenantId,
      coordinate: { kind: "publication", versionId: tenantId, carrierPath: "src/App.tsx" },
      nativeSolidDataOperations: data,
    });
    const operations = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!);
    const mutation = artifact.routes.find(
      (route) => route.path === "src/operations.tsx/addRecord",
    )!;
    expect(mutation.envelope.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "reads", subject: "db.*" }),
        expect.objectContaining({ kind: "writes", subject: "db.*" }),
      ]),
    );
    await new FsArtifactStore(root).publish(artifact);
    const reservation = createServer();
    await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
    const port = (reservation.address() as AddressInfo).port;
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    const origin = `http://127.0.0.1:${port}`;
    const perimeter = validateAnonymousPerimeterConfig({
      localAppId: `local-app:${tenantId}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
    let target: OperationInvocationService | undefined;
    const operationInvocation: OperationInvocationService = {
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
      owns: (reference, pinned) => target?.owns(reference, pinned) ?? false,
      invoke(...args) {
        if (!target) throw new Error("invocation not bound");
        return target.invoke(...args);
      },
    };
    const budgets = { allocPerRequest: 100_000_000, residueDeadlineMs: 2_000 };
    const next = new ServerHost({
      tenantId,
      artifactRoot: root,
      port,
      pg: database.config,
      authToken: "dynamic-db-test",
      budgets,
      runtimePackageMaterialIdentity: `b3:${"d".repeat(32)}`,
      artifactPins: pins,
      operationInvocation,
      applicationDatabasePort: database.port(),
      anonymousPerimeter: perimeter.ok,
      anonymousPerimeterRecordSink() {},
    });
    host = next;
    const serving = next.operationServingAuthority();
    let ordinal = 0;
    target = createOperationInvocationService({
      serving,
      runtime: createServerOperationRuntime({
        tenantId,
        serving,
        sessionStore: { currentSession: () => next.anonymousSessionIncarnation() },
        invocationStore: { currentHandle: () => undefined },
        journal: createInvocationJournalPg({
          database: createPgDatabasePort(database.pool),
          reportSystemFault() {},
        }),
        budgets,
        querySnapshotAttemptFor: (image) => querySnapshotAttemptForHost(next, image),
        mintInvocationId: () => mintInvocationId(`inv:${tenantId}:${++ordinal}`),
      }),
    });
    await next.listen();
    await next.activate(artifact.v);
    const transport = createHttpInvocationTransport({
      fetch: (input, init) => {
        const headers = new Headers(init.headers);
        headers.set("authorization", "Bearer dynamic-db-test");
        headers.set("sec-fetch-site", "same-origin");
        return fetch(`${origin}${input}`, { ...init, headers });
      },
    });
    const invoke = async (
      kind: "operation" | "query",
      args: readonly unknown[],
      name = kind === "query" ? "loadWorkspace" : "addRecord",
    ) => {
      const reference = operations.serverReferences.find(
        (row) => row.transport === kind && row.exportName === name,
      )!;
      const accepted = await transport.acceptServerReference!({
        serverReferenceId: reference.serverReferenceId,
        transport: kind,
        args,
        signal: new AbortController().signal,
      });
      if (!accepted.ok) throw new Error(`native request refused: ${JSON.stringify(accepted)}`);
      return accepted.settlement;
    };
    expect(await invoke("query", [])).toMatchObject({
      status: "succeeded",
      result: { locations: [] },
    });
    const created = await invoke("operation", ["location", "Retained location", ""]);
    expect(created, JSON.stringify(created)).toMatchObject({
      status: "succeeded",
      result: { id: expect.any(String), name: "Retained location" },
    });
    if (created.status !== "succeeded") throw new Error("create failed");
    const expected = [{ id: (created.result as { id: string }).id, name: "Retained location" }];
    expect((await database.query(`select id,name from public."${table}"`)).rows).toEqual(expected);
    expect(await invoke("query", [])).toMatchObject({
      status: "succeeded",
      result: { locations: expected },
    });
    const locationId = expected[0]!.id;
    const room = await invoke("operation", ["room", "Retained room", locationId]);
    const member = await invoke("operation", ["member", "Retained member", "member@example.com"]);
    expect(room).toMatchObject({
      status: "succeeded",
      result: { id: expect.any(String), locationId, capacity: 8 },
    });
    expect(member).toMatchObject({
      status: "succeeded",
      result: { id: expect.any(String), email: "member@example.com" },
    });
    expect(await invoke("operation", ["equipment", "Retained kit", locationId])).toMatchObject({
      status: "succeeded",
      result: { available: 4, locationId },
    });
    if (room.status !== "succeeded" || member.status !== "succeeded")
      throw new Error("resource create failed");
    // `aggregate` reads its one table exactly, so a live query watches only that table.
    const capacityRoute = artifact.routes.find(
      (route) => route.path === "src/operations.tsx/capacityByLocation",
    )!;
    expect(capacityRoute.envelope.effects.filter((effect) => effect.kind === "reads")).toEqual([
      expect.objectContaining({ subject: "rooms", tier: "exact" }),
    ]);
    const capacityRows = (rooms: number, capacity: number) => [{ locationId, rooms, capacity }];
    expect(await invoke("query", [], "capacityByLocation")).toMatchObject({
      status: "succeeded",
      result: capacityRows(1, 8),
    });
    expect(await invoke("query", [], "roomLocations")).toMatchObject({
      status: "succeeded",
      result: [locationId],
    });
    expect(await invoke("query", [], "invalidCapacity")).toMatchObject({
      status: "failed",
      fault: {
        code: "KST_COLLECTION_OPERATION_INVALID",
        repair: {
          id: "correct-collection-operation",
          params: {
            operation: "aggregate",
            collection: "rooms",
            path: "options.measures.capacity.sum",
          },
        },
      },
    });
    // A query through `aggregate` refreshes under `withLiveRefresh`: a write to its table sends
    // `refresh` on the binding its GET opened, and the next read sees the write.
    const capacityId = operations.serverReferences.find(
      (row) => row.transport === "query" && row.exportName === "capacityByLocation",
    )!.serverReferenceId;
    const opened = await fetch(
      `${origin}/_server/data/${encodeURIComponent(capacityId)}?args=${encodeURIComponent("[]")}`,
      { headers: { authorization: "Bearer dynamic-db-test", "sec-fetch-site": "same-origin" } },
    );
    expect(opened.status, await opened.clone().text()).toBe(200);
    const handle = opened.headers.get(QUERY_REFRESH_BINDING_HEADER);
    expect(handle).toEqual(expect.any(String));
    await opened.body?.cancel();
    const frames: QueryRefreshEvent[] = [];
    const refresh = createHttpQueryRefreshTransport({
      fetch: (body, signal) =>
        fetch(`${origin}/_server/query-refresh`, {
          method: "POST",
          headers: {
            authorization: "Bearer dynamic-db-test",
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body,
          signal,
        }),
    }).open({ binding: handle! }, { publish: (event) => void frames.push(event) });
    try {
      await expect.poll(() => frames.some((event) => event.type === "ready")).toBe(true);
      expect(await invoke("operation", ["room", "Second room", locationId])).toMatchObject({
        status: "succeeded",
      });
      await expect
        .poll(() => frames.some((event) => event.type === "refresh"), { timeout: 8_000 })
        .toBe(true);
    } finally {
      refresh.dispose();
    }
    expect(await invoke("query", [], "capacityByLocation")).toMatchObject({
      status: "succeeded",
      result: capacityRows(2, 16),
    });
    // A physical failure after the first authored insert must roll back both
    // booking and history, while preserving the earlier resource transactions.
    await database.exec(
      `alter table booking_history add constraint reject_created check (action <> 'created')`,
    );
    expect(
      await invoke(
        "operation",
        [
          (member.result as { id: string }).id,
          (room.result as { id: string }).id,
          "Must roll back",
          "2026-10-20T09:00:00.000Z",
          "2026-10-20T10:00:00.000Z",
          "",
          "confirmed",
          "UTC",
          "",
        ],
        "saveBooking",
      ),
    ).toMatchObject({ status: "failed" });
    expect((await database.query("select id from bookings")).rows).toEqual([]);
    expect((await database.query("select id from booking_history")).rows).toEqual([]);
    expect(await invoke("query", [])).toMatchObject({
      status: "succeeded",
      result: { locations: expected, bookings: [], history: [] },
    });
    // The broad bound still cannot mint table ownership or a current generation.
    let adapterCalls = 0;
    const locationEntity = artifact.entities!.find((entity) => entity.name === "locations")!;
    const call = moduleDatabaseCapabilityCall({
      version: artifact.v,
      route: mutation,
      serverTableEntities: artifact.serverTableEntities,
      collectionGeneration: "generation-current",
      insertPreparation: {
        mutationId: "packet-control",
        contexts: { "public.locations": { entity: locationEntity } },
      },
      query: async () => {
        adapterCalls += 1;
        return [];
      },
    });
    const id = globalThis.crypto.randomUUID();
    const packet = {
      sql: "insert into public.locations (id, name) values ($1,$2)",
      params: [id, "Packet control"],
      method: "execute",
      collectionGeneration: "generation-current",
      reach: { reads: ["db.*"], writes: ["public.locations"] },
      operation: {
        kind: "insert",
        metadataKind: "insert",
        physical: "public.locations",
        values: { id, name: "Packet control" },
        rawValues: { id, name: "Packet control" },
      },
    };
    const packetArgs = (value: unknown) =>
      admitWorkerDatabasePacketArgs(["db", "query"], [value], true);
    await expect(call(["db", "query"], packetArgs(packet))).resolves.toEqual({ rows: [] });
    expect(adapterCalls).toBe(1);
    adapterCalls = 0;
    const unselected = {
      ...packet,
      sql: packet.sql.replace("public.locations", "public.unadmitted"),
      reach: { reads: ["db.*"], writes: ["public.unadmitted"] },
      operation: { ...packet.operation, physical: "public.unadmitted" },
    };
    await expect(call(["db", "query"], packetArgs(unselected))).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      message: expect.stringContaining("builder operation correspondence is unavailable"),
    });
    await expect(
      call(["db", "query"], packetArgs({ ...packet, collectionGeneration: "generation-stale" })),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      message: expect.stringContaining("collection generation is stale"),
    });
    await expect(call(["db", "query"], [{ ...packet }])).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      message: expect.stringContaining("packet provenance is absent"),
    });
    expect(adapterCalls).toBe(0);
  } finally {
    await host?.close();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
