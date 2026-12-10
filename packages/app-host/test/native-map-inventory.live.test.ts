import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHttpInvocationTransport } from "@karst/client-runtime";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { mintInvocationId } from "@karst/server-operation/host";
import { renderKarstMetadataDdl } from "@karst/db/shape";
import { expect, test } from "vitest";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import {
  deriveProject,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { createPgDatabasePort } from "../src/database-port.js";
import { querySnapshotAttemptForHost, ServerHost } from "../src/host.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";

// Both cases check the authority effects analysis derives through the helpers.
const ANALYSIS_ON = DEFAULT_ADMISSION_CONFIGURATION_V1;

test("the exact inventory lineName helper preserves selected collection authority through admission", async () => {
  const tenantId = "native-map-helper";
  const project = await deriveProject(
    ["App", "operations", "schema"].map((name) => ({
      path: `src/${name}.tsx`,
      source: readFileSync(
        new URL(`./fixtures/native-map-helper/${name}.tsx.txt`, import.meta.url),
        "utf8",
      ),
    })),
    {
      routing: undefined,
      artifactPins: { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` },
      effectsAnalysis: true,
    },
  );
  await admittedNativeClientInput({
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: tenantId,
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    admittedEntityNames: ["products", "customers", "orders", "order_lines", "stock_adjustments"],
  });
  const data = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "src/App.tsx#Inventory",
    }),
    routerActions: project.nativeRouterActions!,
  });
  const artifact = await buildAcceptedProjectArtifact({
    admissionConfiguration: ANALYSIS_ON,
    project,
    tenantId,
    coordinate: { kind: "publication", versionId: tenantId, carrierPath: "src/App.tsx" },
    nativeSolidDataOperations: data,
  });
  const transition = artifact.routes.find(
    (route) => route.path === "src/operations.tsx/transitionOrder",
  );
  expect(transition?.handler).toMatchObject({ kind: "module" });
  expect(transition?.envelope.effects).toEqual(
    expect.arrayContaining([
      { kind: "reads", subject: "order_lines", tier: "exact" },
      { kind: "writes", subject: "products.stock", tier: "exact" },
      { kind: "writes", subject: "orders.status", tier: "exact" },
    ]),
  );
  expect(
    Object.values(artifact.serverModules ?? {}).some((source) =>
      source.includes("function lineName("),
    ),
  ).toBe(true);
});

test("the exact inventory Map and Array.from helper preserve ordered sums through native transactions", async () => {
  // Batch18 run4 call3 as recorded, plus the KST_ACTION_PENDING_SIGNAL_UNSUPPORTED repair of its pending flag: preserve the
  // source that failed effects admission.
  // This gate/runtime proof does not claim that the candidate passes an independent TS check.
  const tenantId = `native-map-${globalThis.crypto.randomUUID()}`;
  const pins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
  const project = await deriveProject(
    ["App", "operations", "schema"].map((name) => ({
      path: `src/${name}.tsx`,
      source: readFileSync(
        new URL(`./fixtures/native-map-inventory/${name}.tsx.txt`, import.meta.url),
        "utf8",
      ),
    })),
    { routing: undefined, artifactPins: pins, effectsAnalysis: true },
  );
  await admittedNativeClientInput({
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: tenantId,
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    admittedEntityNames: [
      "inventory_products",
      "inventory_customers",
      "inventory_orders",
      "inventory_order_lines",
      "inventory_stock_adjustments",
    ],
  });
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
    admissionConfiguration: ANALYSIS_ON,
    project,
    tenantId,
    coordinate: { kind: "publication", versionId: tenantId, carrierPath: "src/App.tsx" },
    nativeSolidDataOperations: data,
  });
  const references = decodeNativeSolidDataOperations(
    artifact.nativeSolidDataOperations!,
  ).serverReferences;
  expect(
    artifact.routes.find((route) => route.path === "src/operations.tsx/createOrder")?.envelope
      .effects,
  ).toContainEqual({
    kind: "writes",
    subject: "inventory_order_lines.quantity",
    tier: "exact",
  });
  expect(
    artifact.routes.find((route) => route.path === "src/operations.tsx/confirmOrder")?.envelope
      .effects,
  ).toContainEqual({
    kind: "writes",
    subject: "inventory_products.stockQuantity",
    tier: "exact",
  });
  const database = await openPostgresTestDatabase();
  const root = await mkdtemp(join(tmpdir(), "native-map-inventory-"));
  let host: ServerHost | undefined;
  try {
    await database.exec(renderKarstMetadataDdl());
    await database.exec(INVOCATION_JOURNAL_DDL);
    await database.exec(`
      create table public.inventory_products (id uuid primary key, sku text unique, name text, category text, "unitPrice" double precision, "stockQuantity" double precision);
      create table public.inventory_customers (id uuid primary key, name text, email text unique);
      create table public.inventory_orders (id uuid primary key, "customerId" text, status text, total double precision);
      create table public.inventory_order_lines (id uuid primary key, "orderId" text, "productId" text, "productName" text, quantity double precision, "unitPrice" double precision);
      create table public.inventory_stock_adjustments (id uuid primary key, "productId" text, quantity double precision, reason text);
    `);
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
      owns: (ref, pinned) => target?.owns(ref, pinned) ?? false,
      invoke(...args) {
        if (target === undefined) throw new Error("invocation not bound");
        return target.invoke(...args);
      },
    };
    const budgets = { allocPerRequest: 100_000_000, residueDeadlineMs: 2_000 };
    const activeHost = new ServerHost({
      tenantId,
      artifactRoot: root,
      port,
      pg: database.config,
      authToken: "native-map-test",
      budgets,
      runtimePackageMaterialIdentity: `b3:${"d".repeat(32)}`,
      artifactPins: pins,
      operationInvocation,
      applicationDatabasePort: database.port(),
      anonymousPerimeter: perimeter.ok,
      anonymousPerimeterRecordSink() {},
    });
    host = activeHost;
    const serving = activeHost.operationServingAuthority();
    let ordinal = 0;
    target = createOperationInvocationService({
      serving,
      runtime: createServerOperationRuntime({
        tenantId,
        serving,
        sessionStore: { currentSession: () => activeHost.anonymousSessionIncarnation() },
        invocationStore: { currentHandle: () => undefined },
        journal: createInvocationJournalPg({
          database: createPgDatabasePort(database.pool),
          reportSystemFault() {},
        }),
        budgets,
        querySnapshotAttemptFor: (image) => querySnapshotAttemptForHost(activeHost, image),
        mintInvocationId: () => mintInvocationId(`inv:${tenantId}:${++ordinal}`),
      }),
    });
    await activeHost.listen();
    await activeHost.activate(artifact.v);
    const statuses: number[] = [];
    const client = createHttpInvocationTransport({
      fetch: async (input, init) => {
        const headers = new Headers(init.headers);
        headers.set("authorization", "Bearer native-map-test");
        headers.set("sec-fetch-site", "same-origin");
        const response = await fetch(`${origin}${input}`, { ...init, headers });
        statuses.push(response.status);
        return response;
      },
    });
    const invoke = async (
      name: string,
      transport: "operation" | "query",
      args: readonly unknown[] = [],
    ) => {
      const ref = references.find((row) => row.exportName === name && row.transport === transport);
      if (ref === undefined) throw new Error(`missing native reference ${name}`);
      const accepted = await client.acceptServerReference!({
        serverReferenceId: ref.serverReferenceId,
        transport,
        args,
        signal: new AbortController().signal,
      });
      if (!accepted.ok) throw new Error(`refused ${name}: ${JSON.stringify(accepted)}`);
      return accepted.settlement;
    };
    for (const [sku, name, unitPrice, stockQuantity] of [
      ["A", "Alpha", 12.5, 10],
      ["B", "Beta", 4, 1],
    ] as const) {
      expect(
        await invoke("addProduct", "operation", [
          { sku, name, category: "test", unitPrice, stockQuantity },
        ]),
      ).toMatchObject({ status: "succeeded", result: true });
    }
    expect(
      await invoke("addCustomer", "operation", [{ name: "Buyer", email: "buyer@example.test" }]),
    ).toMatchObject({ status: "succeeded", result: true });
    const products = (
      await database.query(`select id,name from public.inventory_products order by name`)
    ).rows;
    const alpha = products[0]!.id as string;
    const beta = products[1]!.id as string;
    const customer = (await database.query(`select id from public.inventory_customers`)).rows[0]!
      .id as string;
    expect(
      await invoke("createOrder", "operation", [
        {
          customerId: customer,
          lines: [
            { productId: alpha, quantity: 2 },
            { productId: beta, quantity: 1 },
            { productId: alpha, quantity: 1 },
          ],
        },
      ]),
    ).toMatchObject({ status: "succeeded", result: true });
    const order = (await database.query(`select id,total from public.inventory_orders`)).rows[0]!;
    expect(order.total).toBe(41.5);
    const listed = await invoke("listOrders", "query");
    // The authored find has no sort, so collection reads use line ID order,
    // not the insertion order of the Map's product entries.
    const lineOrder = (
      await database.query(`select "productId" from public.inventory_order_lines order by id`)
    ).rows.map((row) => row.productId);
    expect(listed).toMatchObject({
      status: "succeeded",
      result: [
        {
          id: order.id,
          total: 41.5,
          lines: [
            { productId: alpha, productName: "Alpha", quantity: 3, unitPrice: 12.5 },
            { productId: beta, productName: "Beta", quantity: 1, unitPrice: 4 },
          ].sort((a, b) => lineOrder.indexOf(a.productId) - lineOrder.indexOf(b.productId)),
        },
      ],
    });
    const stock = async () =>
      (
        await database.query(
          `select name,"stockQuantity" from public.inventory_products order by name`,
        )
      ).rows;
    expect(await invoke("confirmOrder", "operation", [{ orderId: order.id }])).toMatchObject({
      status: "succeeded",
    });
    expect(await stock()).toEqual([
      { name: "Alpha", stockQuantity: 7 },
      { name: "Beta", stockQuantity: 0 },
    ]);
    expect(await invoke("cancelOrder", "operation", [{ orderId: order.id }])).toMatchObject({
      status: "succeeded",
    });
    const restored = [
      { name: "Alpha", stockQuantity: 10 },
      { name: "Beta", stockQuantity: 1 },
    ];
    expect(await stock()).toEqual(restored);
    expect(await invoke("cancelOrder", "operation", [{ orderId: order.id }])).toMatchObject({
      status: "failed",
      fault: {
        code: "KST_UNCAUGHT_THROW",
        message: "Error: Only draft or confirmed orders can be cancelled.",
      },
    });
    expect(await stock()).toEqual(restored);
    expect(
      await invoke("createOrder", "operation", [
        {
          customerId: customer,
          lines: [
            { productId: alpha, quantity: 6 },
            { productId: alpha, quantity: 6 },
          ],
        },
      ]),
    ).toMatchObject({ status: "succeeded" });
    const insufficient = (
      await database.query(`select id,total from public.inventory_orders where status='draft'`)
    ).rows[0]!;
    expect(insufficient.total).toBe(150);
    expect(await invoke("confirmOrder", "operation", [{ orderId: insufficient.id }])).toMatchObject(
      {
        status: "failed",
        fault: {
          code: "KST_UNCAUGHT_THROW",
          message: `Error: Insufficient stock for product ${alpha}. No changes were made.`,
        },
      },
    );
    expect(await stock()).toEqual(restored);
    expect(
      (
        await database.query(`select status from public.inventory_orders where id=$1`, [
          insufficient.id,
        ])
      ).rows,
    ).toEqual([{ status: "draft" }]);
    expect(statuses.filter((status) => status === 400)).toHaveLength(2);
    expect(statuses.every((status) => status === 200 || status === 400)).toBe(true);
  } finally {
    await host?.close();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
