// Local-process lifecycle: column cleanup, historical removal, native browser refresh, and the native CSR journeys.
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, describe, expect, it } from "vitest";
import { type ProjectSnapshotV3 } from "@karst/authoring/project-session";
import {
  resolveProjectServiceShapeActivationRefs,
  withProjectServiceManagedDatabasePort,
} from "@karst/app-host/project-database";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { type BoundProjectPublication } from "../src/publication-store.js";
import { type ValidatedProjectRoot } from "../src/project-root.js";
import {
  MemoryProjectLifecycleStore,
  canonicalShapesForPublishedProject,
  PRODUCTION_HOST_PROCESS_TENANT_ID,
  type LocalProcessLifecycleCheckpoint,
  type LocalProcessResourceManifestV2,
  type ProjectLocalProcessLifecycle,
} from "../src/local-process-lifecycle.js";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  ManagedPostgresInfrastructure,
  createProjectManagedPostgresLifecycle,
} from "../src/managed-postgres.js";
import {
  PgliteInfrastructure,
  createProjectPgliteLifecycle,
} from "../src/pglite-infrastructure.js";
import { createRuntimeDatabaseCleanup } from "../src/project-database-cleanup-runtime.js";
import { TEST_INSTALLED_RUNTIME_AUTHORITY } from "./project-dependencies-fixture.js";
import {
  useLocalProcessSuite,
  DOCKER_PROOFS,
  STAGE_B_SHARED_APP,
  type T10Catalog,
  T10_COMPANY_ID,
  T10_TASK_ID,
  buildNativeBrowserBootstrap,
  routePublicationClientFiles,
  chromium,
  cleanupT10WithoutMasking,
  discardProjectDatabase,
  endpointOf,
  expectCommittedWrite,
  first,
  generationPorts,
  lifecycle,
  lifecycles,
  nativeArtifactOf,
  nativeFirst,
  openRefreshStream,
  pgliteLifecycle,
  ports,
  postNative,
  projectFixture,
  storedPublicationAt,
  publishStageBFixture,
  queryDataEvent,
  queryEnvelopeValue,
  queryNative,
  readDatabasePortCatalog,
  readManagedPostgresCatalog,
  runT10PhysicalJourney,
  selectorFor,
  serverHostChildEntryPath,
  t10Additive,
  t10AdditiveRestored,
  t10Destructive,
  t10First,
  t10OverlapAdditive,
  t10OverlapFirst,
  t10OverlapSecond,
  t10Routes,
  t10Snapshots,
  waitUntil,
  waitUntilAsync,
  writeNativeTask,
} from "./local-process-fixture.js";

useLocalProcessSuite([
  "first",
  "nativeFirst",
  "t10First",
  "t10Additive",
  "t10Destructive",
  "t10AdditiveRestored",
  "t10OverlapFirst",
  "t10OverlapSecond",
  "t10OverlapAdditive",
]);

describe("project local-process lifecycle", () => {
  // One Chrome serves the file's browser cases; each case opens its own context.
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const fileBrowser = async () =>
    (browser ??= await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    }));
  afterAll(async () => {
    await browser?.close();
  });

  async function proveLiveCleanupBehavior(
    project: ValidatedProjectRoot,
    service:
      | ReturnType<typeof createProjectPgliteLifecycle>
      | ReturnType<typeof createProjectManagedPostgresLifecycle>,
    observeStopCalls: () => number,
  ): Promise<void> {
    const additive = await service.reconcileAccepted(t10Additive, selectorFor(t10Additive));
    expect(additive.ok, JSON.stringify(additive)).toBe(true);
    if (!additive.ok) return;
    const additiveManifest = additive.active.manifest as LocalProcessResourceManifestV2;
    const additiveRoutes = t10Routes(t10Additive);
    await expectCommittedWrite(
      await endpointOf(additive),
      additiveManifest,
      additiveRoutes.insertCompany,
      {
        id: T10_COMPANY_ID,
        name: "cleanup company",
      },
    );
    await expectCommittedWrite(
      await endpointOf(additive),
      additiveManifest,
      additiveRoutes.insertTask,
      {
        id: T10_TASK_ID,
        title: "before cleanup",
        status: "open",
        amount: 7,
        company: T10_COMPANY_ID,
      },
    );
    await service.withDatabasePort((port) =>
      port.transaction((session) =>
        session.execute({
          sql: "update public.task set note = $1 where id = $2",
          params: ["delete this value", T10_TASK_ID],
          result: "affected-rows",
        }),
      ),
    );

    const destructive = await service.reconcileAccepted(
      t10Destructive,
      selectorFor(t10Destructive),
    );
    expect(destructive.ok, JSON.stringify(destructive)).toBe(true);
    if (!destructive.ok) return;
    const manifest = destructive.active.manifest as LocalProcessResourceManifestV2;
    const origin = await endpointOf(destructive);
    const applicationPid = (
      destructive.active.readiness as {
        readonly evidence: { readonly responder: { readonly processId: number } };
      }
    ).evidence.responder.processId;
    await expect(
      service.withDatabasePort((port) =>
        port.transaction((session) =>
          session.execute({
            sql: "select note from public.task where id = $1",
            params: [T10_TASK_ID],
            result: "rows",
          }),
        ),
      ),
    ).resolves.toMatchObject({ rows: [{ note: "delete this value" }] });

    const selector = selectorFor(t10Destructive);
    const snapshot: ProjectSnapshotV3 = Object.freeze({
      revision: 3,
      accepted: Object.freeze({
        acceptedRevisionId: selector.acceptedRevisionId,
        acceptedRecordId: selector.acceptedRecordId,
      }),
      head: selector.head,
      derivationContextId: `dc1_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    const cleanup = createRuntimeDatabaseCleanup({
      project,
      servedPublication: () => t10Destructive,
      publicationAt: storedPublicationAt,
      host: {
        settleDecision: <T>(operation: (value: ProjectSnapshotV3 | null) => Promise<T>) =>
          operation(snapshot),
      },
      lifecycle: service,
      savedWorkspace: () =>
        Object.freeze({ revision: 1, acceptedVersionId: manifest.acceptedVersionId }),
    });
    await cleanup.recover();
    await cleanup.refresh();
    const plan = cleanup
      .status()
      .plans?.find(
        (candidate) =>
          candidate.entity === "task" &&
          candidate.columns.some((column) => column.field === "note"),
      );
    expect(plan).toBeDefined();
    if (plan === undefined) return;
    const requested = await cleanup.request(plan.cleanupId);
    expect(requested).toMatchObject({
      outcome: "confirmation-required",
      preview: { blockingRevisions: [], plan: { cleanupId: plan.cleanupId } },
    });
    if (requested.operationId === null) throw new Error("cleanup confirmation identity is missing");

    const routes = t10Routes(t10Destructive);
    await expect(
      postNative(origin, manifest, routes.updateTask, {
        id: T10_TASK_ID,
        title: "before confirmed cleanup",
      }),
    ).resolves.toMatchObject({ status: 200, body: { ok: true } });
    const confirmed = cleanup.confirm(requested.operationId);
    const duringQuery = queryNative(origin, routes.listTasks, ["cleanup"], manifest.token);
    await expect(confirmed).resolves.toMatchObject({ outcome: "completed" });
    await expect(duringQuery).resolves.toMatchObject({
      body: [{ id: T10_TASK_ID, title: "before confirmed cleanup" }],
      binding: expect.any(String),
    });
    await expect(
      postNative(origin, manifest, routes.updateTask, {
        id: T10_TASK_ID,
        title: "after cleanup",
      }),
    ).resolves.toMatchObject({
      status: 200,
      body: { ok: true },
    });

    const inspected = await service.inspect();
    expect(inspected).toMatchObject({ ok: true, status: "active" });
    if (!inspected.ok || inspected.status !== "active" || inspected.active === undefined) return;
    expect((inspected.active.manifest as LocalProcessResourceManifestV2).endpoint).toEqual(
      manifest.endpoint,
    );
    expect(
      (
        inspected.active.readiness as {
          readonly evidence: { readonly responder: { readonly processId: number } };
        }
      ).evidence.responder.processId,
    ).toBe(applicationPid);
    expect(observeStopCalls()).toBe(0);
    await expect(
      queryNative(origin, routes.listTasks, ["cleanup"], manifest.token),
    ).resolves.toMatchObject({
      body: [{ id: T10_TASK_ID, title: "after cleanup" }],
    });
    await expect(
      service.withDatabasePort((port) =>
        port.transaction((session) =>
          session.execute({
            sql: `select column_name from information_schema.columns
            where table_schema = 'public' and table_name = 'task' and column_name = 'note'`,
            params: [],
            result: "rows",
          }),
        ),
      ),
    ).resolves.toMatchObject({ rows: [] });

    // After cleanup the removed declaration is an ordinary new optional field:
    // restoring it recreates the column empty instead of restoring values.
    const revert = await service.reconcileAccepted(
      t10AdditiveRestored,
      selectorFor(t10AdditiveRestored),
    );
    expect(revert.ok, JSON.stringify(revert)).toBe(true);
    if (!revert.ok) return;
    await expect(
      service.withDatabasePort((port) =>
        port.transaction((session) =>
          session.execute({
            sql: "select title, note from public.task where id = $1",
            params: [T10_TASK_ID],
            result: "rows",
          }),
        ),
      ),
    ).resolves.toMatchObject({ rows: [{ title: "after cleanup", note: null }] });
  }

  it.runIf(DOCKER_PROOFS)(
    "starts, serves, stops, and reopens the production host on managed Postgres without Zero",
    async () => {
      const { project, lease } = await projectFixture("postgres-managed");
      const [port] = await ports(1);
      const infrastructure = new ManagedPostgresInfrastructure({
        project,
        environment: "production",
        mintProjectInstanceId: () => `local-app:managed-host-${String(process.pid)}`,
      });
      const service = createProjectManagedPostgresLifecycle({
        project,
        environment: "production",
        lease,
        publicationAt: storedPublicationAt,
        lifecycleStore: new MemoryProjectLifecycleStore(),
        portForGeneration: () => port!,
        serverHostChildEntryPath,
        installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
        infrastructure,
      });
      try {
        const active = await service.reconcileAccepted(first, selectorFor(first));
        if (!active.ok) throw new Error(active.detail);
        const endpoint = await endpointOf(active);
        // An anonymous /health receives only { ok: true }; the coordinator's bearer reads the detail.
        await expect(
          fetch(`${endpoint}/health`, {
            headers: {
              authorization: `Bearer ${(active.active.manifest as LocalProcessResourceManifestV2).token}`,
            },
          }).then((response) => response.json()),
        ).resolves.toMatchObject({
          ok: true,
          tenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
          serving: first.receipt.versionId,
        });
        const evidence = active.active.readiness.evidence as {
          readonly absence: { readonly database: boolean; readonly container: boolean };
          readonly managedDatabase?: { readonly resourceManifestDigest: string };
        };
        expect(evidence).toMatchObject({
          absence: { database: false, container: false },
          managedDatabase: {
            resourceManifestDigest: (await infrastructure.manifest()).manifestDigest,
          },
        });

        await expect(infrastructure.startAndProveReady()).resolves.toMatchObject({
          projectInstanceId: (await infrastructure.manifest()).projectInstanceId,
        });

        await expect(service.stop()).resolves.toMatchObject({ ok: true, kind: "stopped" });
        await expect(fetch(`${endpoint}/health`)).rejects.toThrow();
        const restarted = await service.reconcileAccepted(first, selectorFor(first));
        await expect(fetch(`${await endpointOf(restarted)}/health`)).resolves.toMatchObject({
          status: 200,
        });
      } finally {
        await service.stop().catch(() => undefined);
        await discardProjectDatabase(infrastructure).catch(() => undefined);
      }
    },
    120_000,
  );

  it("deletes a confirmed column while the active PGlite application keeps serving", async () => {
    const { project, lease } = await projectFixture();
    const portForGeneration = await generationPorts(4);
    const state = new MemoryProjectLifecycleStore();
    const infrastructure = new PgliteInfrastructure({
      project,
      lease,
      workerEntryPath: join(TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot, "dist/pglite-worker.js"),
      readinessTimeoutMs: 60_000,
    });
    const rawLifecycle = lifecycle(project, lease, state, portForGeneration, {
      readinessTimeoutMs: 60_000,
      borrowedPglite: () => infrastructure.binding(),
      validateBorrowedPgliteManifest: (binding) => infrastructure.validateRetainedBinding(binding),
      resolveShapeActivationRefs: (entities, refs) =>
        infrastructure.withDatabasePort((database) =>
          resolveProjectServiceShapeActivationRefs(database, entities, refs),
        ),
    });
    let stopCalls = 0;
    const observedLifecycle: ProjectLocalProcessLifecycle = Object.freeze({
      ...rawLifecycle,
      stop: async () => {
        stopCalls += 1;
        return rawLifecycle.stop();
      },
    });
    const service = createProjectPgliteLifecycle({
      project,
      lease,
      publicationAt: storedPublicationAt,
      portForGeneration,
      infrastructure,
      processLifecycle: observedLifecycle,
    });
    lifecycles.push(service);

    await proveLiveCleanupBehavior(project, service, () => stopCalls);
  }, 90_000);

  it("serves a historical exact removal when the accepted occurrence reuses the module", async () => {
    expect(t10OverlapFirst.receipt.versionId).toBe(t10OverlapAdditive.receipt.versionId);
    expect(t10OverlapAdditive.receipt.versionId).toBe(t10OverlapSecond.receipt.versionId);
    expect(canonicalShapesForPublishedProject(t10OverlapFirst)).toEqual(
      canonicalShapesForPublishedProject(t10OverlapSecond),
    );
    expect(canonicalShapesForPublishedProject(t10OverlapAdditive)).not.toEqual(
      canonicalShapesForPublishedProject(t10OverlapSecond),
    );

    const { project, lease } = await projectFixture();
    const portForGeneration = await generationPorts(4);
    const state = new MemoryProjectLifecycleStore();
    const infrastructure = new PgliteInfrastructure({
      project,
      lease,
      workerEntryPath: join(TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot, "dist/pglite-worker.js"),
      readinessTimeoutMs: 60_000,
    });
    const processLifecycle = lifecycle(project, lease, state, portForGeneration, {
      readinessTimeoutMs: 60_000,
      borrowedPglite: () => infrastructure.binding(),
      validateBorrowedPgliteManifest: (binding) => infrastructure.validateRetainedBinding(binding),
      resolveShapeActivationRefs: (entities, refs) =>
        infrastructure.withDatabasePort((database) =>
          resolveProjectServiceShapeActivationRefs(database, entities, refs),
        ),
    });
    const service = createProjectPgliteLifecycle({
      project,
      lease,
      publicationAt: storedPublicationAt,
      portForGeneration,
      infrastructure,
      processLifecycle,
    });
    lifecycles.push(service);

    const base = await service.reconcileAccepted(t10OverlapFirst, selectorFor(t10OverlapFirst));
    expect(base.ok, JSON.stringify(base)).toBe(true);
    const additive = await service.reconcileAccepted(
      t10OverlapAdditive,
      selectorFor(t10OverlapAdditive),
    );
    expect(additive.ok, JSON.stringify(additive)).toBe(true);
    const removed = await service.reconcileAccepted(
      t10OverlapSecond,
      selectorFor(t10OverlapSecond),
    );
    const observed = await service.inspect();
    expect(observed).toMatchObject({
      ok: true,
      status: "active",
      active: {
        publication: { acceptedRevisionId: selectorFor(t10OverlapSecond).acceptedRevisionId },
      },
    });
    expect(removed.ok, JSON.stringify(removed)).toBe(true);
  }, 120_000);

  it.runIf(DOCKER_PROOFS)(
    "deletes a confirmed column while the active managed-Postgres application keeps serving",
    async () => {
      const { project, lease } = await projectFixture("postgres-managed");
      const portForGeneration = await generationPorts(4);
      const state = new MemoryProjectLifecycleStore();
      const infrastructure = new ManagedPostgresInfrastructure({
        project,
        environment: "production",
        mintProjectInstanceId: () => `local-app:cleanup-${String(process.pid)}`,
      });
      const rawLifecycle = lifecycle(project, lease, state, portForGeneration, {
        readinessTimeoutMs: 60_000,
        managedDatabase: () => infrastructure.connection(),
        resolveShapeActivationRefs: async (entities, refs) => {
          const connection = await infrastructure.connection();
          return withProjectServiceManagedDatabasePort(connection, (database) =>
            resolveProjectServiceShapeActivationRefs(database, entities, refs),
          );
        },
      });
      let stopCalls = 0;
      const observedLifecycle: ProjectLocalProcessLifecycle = Object.freeze({
        ...rawLifecycle,
        stop: async () => {
          stopCalls += 1;
          return rawLifecycle.stop();
        },
      });
      const service = createProjectManagedPostgresLifecycle({
        project,
        environment: "production",
        lease,
        publicationAt: storedPublicationAt,
        lifecycleStore: state,
        portForGeneration,
        serverHostChildEntryPath,
        infrastructure,
        processLifecycle: observedLifecycle,
      });
      lifecycles.push(service);
      let primaryFailure: unknown;
      try {
        await proveLiveCleanupBehavior(project, service, () => stopCalls);
      } catch (error) {
        primaryFailure = error;
        throw error;
      } finally {
        await cleanupT10WithoutMasking(primaryFailure, [
          async () => {
            const stopped = await service.stop();
            if (!stopped.ok)
              throw new Error(`cleanup proof teardown refused: ${JSON.stringify(stopped)}`);
          },
          () => discardProjectDatabase(infrastructure),
        ]);
      }
    },
    90_000,
  );

  // CSR evidence: one admitted managed query rendered through a route
  // shared by two sibling paths, refreshed by a committed write, and handed
  // off across client navigation. Root-shape derivation variants are covered
  // by packages/authoring/test/solid-compiler-stage-b.test.ts.
  it("Stage B R3 renders a settled managed query through the shared-sibling-route root", async () => {
    const source = `${STAGE_B_SHARED_APP}
export function Other() { return <main>other</main>; }
const Router = createRouter({ routes: [
  { path: "/", component: App },
  { path: "/right", component: App },
  { path: "/other", component: Other },
] });
export default function Root() { return <Router>{(props) => props.children}</Router>; }
`;
    const publication = await publishStageBFixture(source, 107);
    const artifact = nativeArtifactOf(publication);
    if (artifact.nativeSolidDataOperations === undefined) {
      throw new Error("Stage B native operation projection is missing");
    }
    const native = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations);
    const query = native.queries.find((row) => row.exportName === "tasks");
    const queryReference = native.serverReferences.find(
      (reference) =>
        reference.transport === "query" &&
        reference.serverReferenceId === query?.sourceServerReferenceId,
    );
    const matchingQueryReads = native.reads.filter((read) => read.queryId === query?.queryId);
    const queryRead = matchingQueryReads.find((read) =>
      native.activeView.some((view) => view.queryUseSiteId === read.queryUseSiteId),
    );
    const writeRoute = artifact.routes.find(
      (route) => route.handler.kind === "module" && route.handler.export === "persistTask",
    );
    if (
      queryReference === undefined ||
      query === undefined ||
      queryRead === undefined ||
      writeRoute === undefined
    ) {
      throw new Error("Stage B admitted query/write correspondence is missing");
    }
    const rootRoute = native.routes.find((route) => route.pathContract === "/");
    const rightRoute = native.routes.find((route) => route.pathContract === "/right");
    const otherRoute = native.routes.find((route) => route.pathContract === "/other");
    if (rootRoute === undefined || rightRoute === undefined || otherRoute === undefined) {
      throw new Error("Stage B shared route projection is incomplete");
    }
    expect(matchingQueryReads).toHaveLength(1);
    expect(matchingQueryReads[0]?.ownerRouteIds).toEqual(
      [rootRoute.routeId, rightRoute.routeId].sort(),
    );
    expect(
      native.activeView
        .filter((view) => view.queryUseSiteId === matchingQueryReads[0]?.queryUseSiteId)
        .map((view) => view.leafRouteId)
        .sort(),
    ).toEqual([rootRoute.routeId, rightRoute.routeId].sort());
    expect(native.activeView.some((view) => view.leafRouteId === otherRoute.routeId)).toBe(false);
    expect(queryRead.queryUseSiteId).toEqual(expect.any(String));
    expect(native.activeView).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ queryUseSiteId: queryRead.queryUseSiteId }),
      ]),
    );
    const expectedQueryPath = `/_server/data/${encodeURIComponent(queryReference.serverReferenceId)}`;
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const service = pgliteLifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!);
    const launched = await service.reconcileAccepted(publication, selectorFor(publication));
    expect(launched.ok, JSON.stringify(launched)).toBe(true);
    if (!launched.ok) throw new Error(launched.detail);
    const origin = await endpointOf(launched);
    const manifest = launched.active.manifest as LocalProcessResourceManifestV2;
    const bootstrap = await buildNativeBrowserBootstrap(publication);
    const context = await (await fileBrowser()).newContext();
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      const queryResponses: Array<{
        readonly url: string;
        readonly status: number;
        readonly binding: string | null;
        readonly body: string;
      }> = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("response", (response) => {
        if (!response.url().includes("/_server/data/")) return;
        const url = response.url();
        const binding = response.headers()["x-karst-query-binding"] ?? null;
        void response.text().then(
          (body) => queryResponses.push({ url, status: response.status(), binding, body }),
          (error: unknown) => errors.push(error instanceof Error ? error.message : String(error)),
        );
      });
      await page.route(`${origin}/`, (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html",
          body: '<!doctype html><html><body><div id="root"></div><script type="module" src="/stage-b.js"></script></body></html>',
        }),
      );
      await page.route(`${origin}/stage-b.js`, (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/javascript",
          body: Buffer.from(bootstrap),
        }),
      );
      await routePublicationClientFiles(page, origin, publication);
      await page.goto(`${origin}/`);
      await waitUntilAsync(async () => {
        if (queryResponses.length === 0) return false;
        return page.evaluate((expectedText) => {
          const target = globalThis as typeof globalThis & {
            __karstNativeBrowser?: {
              booted: boolean;
              events?: readonly {
                readonly type?: string;
                readonly status?: number;
                readonly body?: string;
              }[];
              connections?: readonly {
                readonly binding?: string;
                readonly events?: readonly { readonly type?: string }[];
              }[];
            };
          };
          const runtime = target.__karstNativeBrowser;
          const connections = runtime?.connections ?? [];
          return (
            runtime?.booted === true &&
            runtime.events?.some((event) => event.type === "data" && event.status === 200) ===
              true &&
            connections.length === 1 &&
            connections[0]?.events?.some((event) => event.type === "ready") === true &&
            document.querySelector("#root main") !== null &&
            document.querySelector("#root main")?.textContent === expectedText
          );
        }, "[]");
      }, 30_000).catch(async (error: unknown) => {
        const runtime = await page.evaluate(() => {
          const target = globalThis as typeof globalThis & {
            __karstNativeBrowser?: {
              booted: boolean;
              diagnostics: readonly unknown[];
              events: readonly unknown[];
              connections: readonly unknown[];
            };
          };
          return {
            ...target.__karstNativeBrowser,
            handle: undefined,
            html: document.querySelector("#root")?.innerHTML,
          };
        });
        throw new Error(JSON.stringify({ errors, queryResponses, runtime }), { cause: error });
      });
      const observed = await page.evaluate(() => {
        const target = globalThis as typeof globalThis & {
          __karstNativeBrowser?: {
            booted: boolean;
            diagnostics: readonly unknown[];
            events?: readonly Readonly<Record<string, unknown>>[];
            connections?: readonly {
              readonly binding: string;
              readonly events: readonly Readonly<Record<string, unknown>>[];
            }[];
          };
          __karstStageBQuery?: () => unknown;
        };
        return {
          booted: target.__karstNativeBrowser?.booted,
          diagnostics: target.__karstNativeBrowser?.diagnostics,
          data: target.__karstNativeBrowser?.events?.filter((event) => event.type === "data"),
          connections: target.__karstNativeBrowser?.connections,
          query: target.__karstStageBQuery?.(),
          html: document.querySelector("#root")?.innerHTML,
          text: document.querySelector("#root main")?.textContent ?? null,
          wrapper: document.querySelector("#root #stage-b-wrapper main") !== null,
        };
      });
      expect(errors).toEqual([]);
      expect(queryResponses).toHaveLength(1);
      const queryResponse = queryResponses[0]!;
      expect(new URL(queryResponse.url).pathname).toBe(expectedQueryPath);
      expect(queryResponse.status).toBe(200);
      expect(queryResponse.binding).toEqual(expect.any(String));
      expect(queryEnvelopeValue(queryResponse.body)).toEqual([]);
      expect(observed).toMatchObject({ booted: true, diagnostics: [] });
      expect(observed.data?.map(queryDataEvent)).toEqual([
        { type: "data", status: 200, value: [] },
      ]);
      expect(observed.connections).toHaveLength(1);
      expect(observed.connections?.[0]?.binding).toBe(queryResponse.binding);
      expect(observed.connections?.[0]?.events).toEqual([
        expect.objectContaining({ type: "ready" }),
      ]);
      expect(observed.text, JSON.stringify(observed)).toBe("[]");

      const task = {
        id: "00000000-0000-8000-8000-0000000000b1",
        title: "stage-b-first-task",
      } as const;
      await writeNativeTask(origin, manifest, writeRoute.path, task);
      const expectedWriteText = JSON.stringify([task]);
      await waitUntilAsync(async () => {
        if (queryResponses.length < 2) return false;
        return page.evaluate(
          ({ expectedText, responseBindings }) => {
            const target = globalThis as typeof globalThis & {
              __karstNativeBrowser?: {
                connections?: readonly {
                  readonly binding?: string;
                  readonly events?: readonly { readonly type?: string }[];
                }[];
              };
            };
            const connections = target.__karstNativeBrowser?.connections ?? [];
            return (
              connections.length >= 2 &&
              responseBindings.includes(connections.at(-1)?.binding ?? null) &&
              connections.at(-1)?.events?.some((event) => event.type === "ready") === true &&
              document.querySelector("#root main")?.textContent === expectedText
            );
          },
          {
            expectedText: expectedWriteText,
            responseBindings: queryResponses.slice(1).map((response) => response.binding),
          },
        );
      }, 30_000).catch(async (error: unknown) => {
        const runtime = await page.evaluate(() => {
          const target = globalThis as typeof globalThis & {
            __karstNativeBrowser?: {
              booted: boolean;
              diagnostics: readonly unknown[];
              events: readonly unknown[];
              connections: readonly unknown[];
            };
          };
          return {
            ...target.__karstNativeBrowser,
            handle: undefined,
            text: document.querySelector("#root main")?.textContent ?? null,
          };
        });
        throw new Error(JSON.stringify({ expectedWriteText, errors, queryResponses, runtime }), {
          cause: error,
        });
      });
      const afterWrite = await page.evaluate(() => {
        const target = globalThis as typeof globalThis & {
          __karstNativeBrowser?: {
            diagnostics: readonly unknown[];
            events?: readonly Readonly<Record<string, unknown>>[];
            connections?: readonly {
              readonly binding: string;
              readonly disposed: boolean;
              readonly events: readonly Readonly<Record<string, unknown>>[];
            }[];
          };
        };
        return {
          data: target.__karstNativeBrowser?.events?.filter((event) => event.type === "data"),
          connections: target.__karstNativeBrowser?.connections,
          diagnostics: target.__karstNativeBrowser?.diagnostics,
          text: document.querySelector("#root main")?.textContent ?? null,
        };
      });
      const writeResponses = queryResponses.slice(1);
      expect(writeResponses.length).toBeGreaterThanOrEqual(1);
      for (const response of writeResponses) {
        expect(new URL(response.url).pathname).toBe(expectedQueryPath);
        expect(response.status).toBe(200);
        expect(response.binding).toEqual(expect.any(String));
        expect(queryEnvelopeValue(response.body)).toEqual([task]);
      }
      const dataAfterWrite = afterWrite.data?.map(queryDataEvent);
      expect(dataAfterWrite?.length).toBeGreaterThanOrEqual(2);
      expect(dataAfterWrite?.[0]).toEqual({ type: "data", status: 200, value: [] });
      for (const event of dataAfterWrite?.slice(1) ?? []) {
        expect(event).toEqual({ type: "data", status: 200, value: [task] });
      }
      const writeBinding = afterWrite.connections?.at(-1)?.binding;
      expect(writeBinding).toEqual(expect.any(String));
      expect(writeResponses.some((response) => response.binding === writeBinding)).toBe(true);
      expect(afterWrite.connections?.filter((connection) => !connection.disposed)).toEqual([
        expect.objectContaining({
          binding: writeBinding,
          events: [expect.objectContaining({ type: "ready" })],
        }),
      ]);
      expect(afterWrite.text).toBe(expectedWriteText);
      expect(afterWrite.diagnostics).toEqual([]);
      expect(errors).toEqual([]);

      const firstBinding = queryResponses[0]!.binding;
      expect(firstBinding).toEqual(expect.any(String));
      expect(writeBinding).not.toBe(firstBinding);
      await page.evaluate(() => {
        const anchor = document.querySelector<HTMLAnchorElement>('a[href="/right?side=right"]');
        if (anchor === null) throw new Error("right navigation anchor is missing");
        anchor.click();
      });
      await waitUntilAsync(async () => {
        const rightBindings = queryResponses
          .filter(
            (response) =>
              new URL(response.url).searchParams.get("args") === JSON.stringify(["?side=right"]),
          )
          .map((response) => response.binding);
        if (rightBindings.length === 0) return false;
        return page.evaluate(
          ({ expectedText, rightBindings, priorBinding }) => {
            const target = globalThis as typeof globalThis & {
              __karstNativeBrowser?: {
                connections?: readonly {
                  readonly binding?: string;
                  readonly disposed?: boolean;
                  readonly events?: readonly { readonly type?: string }[];
                }[];
              };
            };
            const connections = target.__karstNativeBrowser?.connections ?? [];
            return (
              document.querySelector("#root main")?.textContent === expectedText &&
              rightBindings.includes(connections.at(-1)?.binding ?? null) &&
              connections.at(-1)?.events?.some((event) => event.type === "ready") === true &&
              connections.some(
                (connection) => connection.binding === priorBinding && connection.disposed === true,
              )
            );
          },
          {
            expectedText: expectedWriteText,
            rightBindings,
            priorBinding: writeBinding,
          },
        );
      }, 30_000);
      const afterRight = await page.evaluate(() => {
        const target = globalThis as typeof globalThis & {
          __karstNativeBrowser?: {
            connections?: readonly {
              readonly binding: string;
              readonly disposed: boolean;
            }[];
          };
        };
        return {
          connections: target.__karstNativeBrowser?.connections,
          pathname: location.pathname,
          text: document.querySelector("#root main")?.textContent ?? null,
        };
      });
      const rightBinding = afterRight.connections?.at(-1)?.binding;
      const rightResponse = queryResponses.find((response) => response.binding === rightBinding);
      expect(rightBinding).toEqual(expect.any(String));
      expect(rightBinding).not.toBe(writeBinding);
      expect(rightResponse).toBeDefined();
      expect(new URL(rightResponse!.url).pathname).toBe(expectedQueryPath);
      expect(new URL(rightResponse!.url).searchParams.get("args")).toBe(
        JSON.stringify(["?side=right"]),
      );
      expect(queryEnvelopeValue(rightResponse!.body)).toEqual([task]);
      expect(afterRight.pathname).toBe("/right");
      expect(afterRight.text).toBe(JSON.stringify([task]));
      expect(afterRight.connections?.filter((connection) => !connection.disposed)).toEqual([
        expect.objectContaining({
          binding: rightBinding,
          events: [expect.objectContaining({ type: "ready" })],
        }),
      ]);

      await page.evaluate(() => {
        const anchor = document.querySelector<HTMLAnchorElement>('a[href="/other"]');
        if (anchor === null) throw new Error("other navigation anchor is missing");
        anchor.click();
      });
      await waitUntilAsync(
        () =>
          page.evaluate(() => {
            const target = globalThis as typeof globalThis & {
              __karstNativeBrowser?: {
                connections?: readonly { readonly disposed?: boolean }[];
                diagnostics?: readonly unknown[];
              };
            };
            const connections = target.__karstNativeBrowser?.connections ?? [];
            return (
              document.querySelector("#root main")?.textContent === "other" &&
              connections.length >= 3 &&
              connections.every((connection) => connection.disposed === true)
            );
          }),
        30_000,
      );
      const afterOther = await page.evaluate(() => {
        const target = globalThis as typeof globalThis & {
          __karstNativeBrowser?: {
            connections?: readonly { readonly binding: string; readonly disposed: boolean }[];
            diagnostics?: readonly unknown[];
          };
        };
        const connections = target.__karstNativeBrowser?.connections ?? [];
        return {
          connections,
          active: connections.filter((connection) => !connection.disposed),
          diagnostics: target.__karstNativeBrowser?.diagnostics,
          pathname: location.pathname,
          text: document.querySelector("#root main")?.textContent ?? null,
        };
      });
      expect(afterOther.text).toBe("other");
      expect(afterOther.pathname).toBe("/other");
      expect(afterOther.active).toEqual([]);
      expect(afterOther.connections?.length).toBeGreaterThanOrEqual(3);
      expect(afterOther.diagnostics).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 120_000);

  it("Stage B C3/C4 retries a failed managed query through Errored fallback", async () => {
    const source = `
import { query, revalidate } from "@solidjs/router";
import { createMemo, Errored, Loading } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
import { listTasks } from "./query-source";
export const tasks = withLiveRefresh(query(listTasks, "tasks"));
export default function App() {
  const rows = createMemo(() => tasks(location.search));
  function retry(key: string, reset: () => void) {
    revalidate(key);
    reset();
  }
  return <Errored fallback={(error, reset) => <section id="retry-error">
    <p>{JSON.stringify(error())}</p>
    <button onClick={() => retry(tasks.key, reset)}>Retry</button>
  </section>}>
    <Loading fallback={<main>loading</main>}>
      <main>{JSON.stringify(rows())}</main>
    </Loading>
  </Errored>;
}
`;
    const publication = await publishStageBFixture(source, 108);
    const artifact = nativeArtifactOf(publication);
    if (artifact.nativeSolidDataOperations === undefined) {
      throw new Error("Stage B C3/C4 native operation projection is missing");
    }
    const native = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations);
    const query = native.queries.find((row) => row.exportName === "tasks");
    const queryReference = native.serverReferences.find(
      (reference) =>
        reference.transport === "query" &&
        reference.serverReferenceId === query?.sourceServerReferenceId,
    );
    if (queryReference === undefined || query === undefined) {
      throw new Error("Stage B C3/C4 admitted query correspondence is missing");
    }
    const expectedQueryPath = `/_server/data/${encodeURIComponent(queryReference.serverReferenceId)}`;
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const service = pgliteLifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!);
    const launched = await service.reconcileAccepted(publication, selectorFor(publication));
    expect(launched.ok, JSON.stringify(launched)).toBe(true);
    if (!launched.ok) throw new Error(launched.detail);
    const origin = await endpointOf(launched);
    const bootstrap = await buildNativeBrowserBootstrap(publication);
    const context = await (await fileBrowser()).newContext();
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      const queryResponses: Array<{
        readonly url: string;
        readonly status: number;
        readonly binding: string | null;
        readonly body: string;
      }> = [];
      let injectedFailure = false;
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("response", (response) => {
        if (!response.url().includes("/_server/data/")) return;
        const url = response.url();
        const binding = response.headers()["x-karst-query-binding"] ?? null;
        void response.text().then(
          (body) => queryResponses.push({ url, status: response.status(), binding, body }),
          (error: unknown) => errors.push(error instanceof Error ? error.message : String(error)),
        );
      });
      await page.route(`${origin}${expectedQueryPath}*`, async (route) => {
        const requestUrl = new URL(route.request().url());
        if (!injectedFailure && requestUrl.pathname === expectedQueryPath) {
          injectedFailure = true;
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "injected Stage B query failure" }),
          });
          return;
        }
        await route.continue();
      });
      await page.route(`${origin}/`, (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html",
          body: '<!doctype html><html><body><div id="root"></div><script type="module" src="/stage-b.js"></script></body></html>',
        }),
      );
      await page.route(`${origin}/stage-b.js`, (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/javascript",
          body: Buffer.from(bootstrap),
        }),
      );
      await routePublicationClientFiles(page, origin, publication);
      await page.goto(`${origin}/`);
      await waitUntilAsync(async () => {
        if (queryResponses.length === 0) return false;
        return page.evaluate(() => {
          const target = globalThis as typeof globalThis & {
            __karstNativeBrowser?: {
              booted?: boolean;
              diagnostics?: readonly unknown[];
            };
          };
          return (
            target.__karstNativeBrowser?.booted === true &&
            document.querySelector("#retry-error") !== null
          );
        });
      }, 30_000).catch(async (error: unknown) => {
        const observed = await page.evaluate(() => {
          const target = globalThis as Record<string, unknown>;
          return {
            runtime: target["__karstNativeBrowser"],
            html: document.querySelector("#root")?.innerHTML,
          };
        });
        throw new Error(JSON.stringify({ errors, queryResponses, observed }), { cause: error });
      });
      const failed = await page.evaluate(() => ({
        message: document.querySelector("#retry-error p")?.textContent ?? null,
        button: document.querySelector<HTMLButtonElement>("#retry-error button") !== null,
      }));
      expect(injectedFailure).toBe(true);
      expect(queryResponses).toHaveLength(1);
      expect(queryResponses[0]!.status).toBe(500);
      expect(queryResponses[0]!.binding).toBeNull();
      expect(new URL(queryResponses[0]!.url).pathname).toBe(expectedQueryPath);
      expect(failed.button).toBe(true);
      expect(failed.message).toEqual(expect.any(String));
      expect(JSON.parse(failed.message!)).toMatchObject({
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        message: "authoritative query producer invariant",
      });

      await page.locator("#retry-error button").click();
      await waitUntilAsync(async () => {
        if (queryResponses.length < 2) return false;
        return page.evaluate(() => {
          const target = globalThis as typeof globalThis & {
            __karstNativeBrowser?: {
              connections?: readonly {
                readonly binding?: string;
                readonly events?: readonly { readonly type?: string }[];
              }[];
            };
          };
          const connections = target.__karstNativeBrowser?.connections ?? [];
          return (
            document.querySelector("#retry-error") === null &&
            document.querySelector("#root main")?.textContent === "[]" &&
            connections.some(
              (connection) => connection.events?.some((event) => event.type === "ready") === true,
            )
          );
        });
      }, 30_000);
      const retried = await page.evaluate(() => {
        const target = globalThis as typeof globalThis & {
          __karstNativeBrowser?: {
            booted?: boolean;
            diagnostics?: readonly unknown[];
            events?: readonly Readonly<Record<string, unknown>>[];
            connections?: readonly {
              readonly binding: string;
              readonly events: readonly Readonly<Record<string, unknown>>[];
            }[];
          };
        };
        return {
          diagnostics: target.__karstNativeBrowser?.diagnostics,
          data: target.__karstNativeBrowser?.events?.filter((event) => event.type === "data"),
          connections: target.__karstNativeBrowser?.connections,
          text: document.querySelector("#root main")?.textContent ?? null,
          fallback: document.querySelector("#retry-error") !== null,
        };
      });
      expect(queryResponses).toHaveLength(2);
      expect(queryResponses[1]!.status).toBe(200);
      expect(new URL(queryResponses[1]!.url).pathname).toBe(expectedQueryPath);
      expect(queryResponses[1]!.binding).toEqual(expect.any(String));
      const successfulBinding = queryResponses[1]!.binding;
      expect(queryEnvelopeValue(queryResponses[1]!.body)).toEqual([]);
      expect(retried.text).toBe("[]");
      expect(retried.fallback).toBe(false);
      expect(retried.data?.map(queryDataEvent)).toEqual([
        {
          type: "data",
          status: 500,
          body: JSON.stringify({ error: "injected Stage B query failure" }),
        },
        { type: "data", status: 200, value: [] },
      ]);
      expect(retried.connections).toEqual([
        expect.objectContaining({
          binding: successfulBinding,
          events: [expect.objectContaining({ type: "ready" })],
        }),
      ]);
      // The injected 500 is an unknown acceptance outcome: the read publishes it as a contained
      // system fault although the app's own Errored caught it (`publishReadHostFault`), once.
      expect(retried.diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
          fault: "system",
          contained: true,
          params: expect.objectContaining({ slot: "src/app.tsx#App" }),
        }),
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 120_000);

  it("two browser bindings refresh from one admitted native PGlite write", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const state = new MemoryProjectLifecycleStore();
    const pgliteDir = join(project.karstDirectory, "runtime", "pglite");
    const service = pgliteLifecycle(project, lease, state, () => port!, {
      readinessTimeoutMs: 60_000,
    });
    const launched = await service.reconcileAccepted(nativeFirst, selectorFor(nativeFirst));
    expect(launched.ok, JSON.stringify(launched)).toBe(true);
    if (!launched.ok) return;
    const origin = await endpointOf(launched);
    const launchedManifest = launched.active.manifest as LocalProcessResourceManifestV2;
    const artifact = nativeArtifactOf(nativeFirst);
    if (artifact.nativeSolidDataOperations === undefined) {
      throw new Error("native operations artifact is missing");
    }
    const native = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations);
    const query = native.queries.find((row) => row.exportName === "tasks");
    const queryReference = native.serverReferences.find(
      (reference) =>
        reference.transport === "query" &&
        reference.serverReferenceId === query?.sourceServerReferenceId,
    );
    const writeRoute = artifact.routes.find(
      (route) => route.handler.kind === "module" && route.handler.export === "persistTask",
    );
    if (queryReference === undefined || writeRoute === undefined || query === undefined) {
      throw new Error("admitted native query/write correspondence is incomplete");
    }

    const [firstA, firstB] = await Promise.all([
      queryNative(origin, queryReference.serverReferenceId, ["browser-a"]),
      queryNative(origin, queryReference.serverReferenceId, ["browser-b"]),
    ]);
    expect(firstA.body).toEqual([]);
    expect(firstB.body).toEqual([]);
    expect(firstA.binding).not.toBe(firstB.binding);
    const [streamA, streamB] = await Promise.all([
      openRefreshStream(origin, firstA.binding),
      openRefreshStream(origin, firstB.binding),
    ]);
    let replacementStreams:
      | readonly [
          Awaited<ReturnType<typeof openRefreshStream>>,
          Awaited<ReturnType<typeof openRefreshStream>>,
        ]
      | undefined;
    let predecessorStreamsClosed = false;
    try {
      const taskId = "00000000-0000-8000-8000-000000000001";
      const write = await fetch(`${origin}/${writeRoute.path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${launchedManifest.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ id: taskId, title: "committed-refresh" }),
      });
      const writeBody = await write.text();
      expect(write.status, writeBody).toBe(200);
      await Promise.all([
        waitUntil(() => streamA.frames.some((frame) => frame.type === "refresh")),
        waitUntil(() => streamB.frames.some((frame) => frame.type === "refresh")),
      ]);
      for (const frame of [...streamA.frames, ...streamB.frames]) {
        expect(Object.keys(frame).sort()).toEqual(["generation", "type"]);
        expect(frame).not.toHaveProperty("value");
        expect(frame).not.toHaveProperty("cursor");
      }

      const [replacementA, replacementB] = await Promise.all([
        queryNative(origin, queryReference.serverReferenceId, ["browser-a"]),
        queryNative(origin, queryReference.serverReferenceId, ["browser-b"]),
      ]);
      const expected = [{ id: taskId, title: "committed-refresh" }];
      expect(replacementA.body).toEqual(expected);
      expect(replacementB.body).toEqual(expected);
      expect(replacementA.binding).not.toBe(firstA.binding);
      expect(replacementB.binding).not.toBe(firstB.binding);
      expect(query.sourceServerReferenceId).toBe(queryReference.serverReferenceId);
      expect(native.queries.filter((row) => row.queryId === query.queryId)).toHaveLength(1);

      replacementStreams = await Promise.all([
        openRefreshStream(origin, replacementA.binding),
        openRefreshStream(origin, replacementB.binding),
      ]);
      for (const stream of replacementStreams) {
        expect(stream.frames).toHaveLength(1);
        expect(stream.frames[0]).toMatchObject({ type: "ready" });
        expect(Object.keys(stream.frames[0]!).sort()).toEqual(["generation", "type"]);
      }
      await Promise.all([streamA.close(), streamB.close()]);
      predecessorStreamsClosed = true;
    } finally {
      await Promise.all([
        ...(predecessorStreamsClosed ? [] : [streamA.close(), streamB.close()]),
        ...(replacementStreams?.map((stream) => stream.close()) ?? []),
      ]);
    }

    const stopped = await service.stop();
    expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true });
    const persisted = new PGlite(pgliteDir);
    try {
      await persisted.waitReady;
      await expect(persisted.query(`select title from public.task`)).resolves.toMatchObject({
        rows: [{ title: "committed-refresh" }],
      });
      await expect(
        persisted.query(`select count(*)::int as count from karst.change_facts`),
      ).resolves.toMatchObject({ rows: [{ count: 1 }] });
    } finally {
      await persisted.close();
    }
  }, 120_000);

  describe.each([
    { name: "PGlite", kind: "pglite" as const, enabled: true },
    { name: "managed Postgres", kind: "postgres-managed" as const, enabled: DOCKER_PROOFS },
  ])("B T10 generated dual-vehicle E2E on $name", (vehicle) => {
    const test = vehicle.enabled ? it : it.skip;

    test("T0 preserves additive and destructive committed activations and overlap across exact retries", async () => {
      let prior = t10First;
      let candidate = t10Additive;
      const { project, lease } = await projectFixture(vehicle.kind);
      const portForGeneration = await generationPorts(4);
      const state = new MemoryProjectLifecycleStore();
      const managedInfrastructure =
        vehicle.kind === "postgres-managed"
          ? new ManagedPostgresInfrastructure({
              project,
              environment: "production",
              mintProjectInstanceId: () => `local-app:t0-${process.pid}`,
            })
          : undefined;
      const pgliteInfrastructure =
        vehicle.kind === "pglite"
          ? new PgliteInfrastructure({
              project,
              lease,
              workerEntryPath: join(
                TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot,
                "dist/pglite-worker.js",
              ),
              readinessTimeoutMs: 60_000,
              mintProjectInstanceId: () => `local-app:t0-${process.pid}`,
            })
          : undefined;
      const readCatalog = async () =>
        managedInfrastructure === undefined
          ? pgliteInfrastructure!.withDatabasePort(readDatabasePortCatalog)
          : readManagedPostgresCatalog(await managedInfrastructure.connection());
      let committedCatalog: T10Catalog | undefined;
      let probeFailure: unknown;
      let injected = false;
      const processLifecycle = lifecycle(project, lease, state, portForGeneration, {
        readinessTimeoutMs: 60_000,
        ...(managedInfrastructure === undefined
          ? {
              borrowedPglite: () => pgliteInfrastructure!.binding(),
              validateBorrowedPgliteManifest: (
                binding: Parameters<PgliteInfrastructure["validateRetainedBinding"]>[0],
              ) => pgliteInfrastructure!.validateRetainedBinding(binding),
              resolveShapeActivationRefs: (entities, refs) =>
                pgliteInfrastructure!.withDatabasePort((database) =>
                  resolveProjectServiceShapeActivationRefs(database, entities, refs),
                ),
            }
          : {
              managedDatabase: () => managedInfrastructure.connection(),
              resolveShapeActivationRefs: async (entities, refs) => {
                const connection = await managedInfrastructure.connection();
                return withProjectServiceManagedDatabasePort(connection, (database) =>
                  resolveProjectServiceShapeActivationRefs(database, entities, refs),
                );
              },
            }),
        dependencies: {
          checkpoint: async (point, manifest) => {
            if (manifest.acceptedVersionId !== candidate.receipt.versionId) return;
            if (point === "successor-host-activated" && !injected) {
              injected = true;
              // The retained host and database have committed activation,
              // while the lifecycle result remains unpublished. Observe
              // the independent database before acknowledging the child.
              try {
                committedCatalog = await readCatalog();
                expect(committedCatalog.activations.at(-1)?.moduleId).toBe(
                  candidate.receipt.versionId,
                );
              } catch (error) {
                // Report the original probe assertion outside lifecycle's
                // failure envelope after the checkpoint returns.
                probeFailure = error;
              }
            }
          },
        },
      });
      const service =
        managedInfrastructure === undefined
          ? createProjectPgliteLifecycle({
              project,
              lease,
              publicationAt: storedPublicationAt,
              portForGeneration,
              infrastructure: pgliteInfrastructure!,
              processLifecycle,
            })
          : createProjectManagedPostgresLifecycle({
              project,
              environment: "production",
              lease,
              publicationAt: storedPublicationAt,
              lifecycleStore: state,
              portForGeneration,
              serverHostChildEntryPath,
              infrastructure: managedInfrastructure,
              processLifecycle,
            });
      let primaryFailure: unknown;
      try {
        const baseline = await service.reconcileAccepted(prior, selectorFor(prior));
        expect(baseline.ok, JSON.stringify(baseline)).toBe(true);
        if (!baseline.ok) throw new Error(baseline.detail);
        const baselineOrigin = await endpointOf(baseline);
        const baselineManifest = baseline.active.manifest as LocalProcessResourceManifestV2;
        await expectCommittedWrite(
          baselineOrigin,
          baselineManifest,
          t10Routes(prior).insertCompany,
          { id: T10_COMPANY_ID, name: "T0 company" },
        );
        await expectCommittedWrite(baselineOrigin, baselineManifest, t10Routes(prior).insertTask, {
          id: T10_TASK_ID,
          title: "baseline",
          status: "open",
          amount: 7,
          company: T10_COMPANY_ID,
        });

        const activation = (publication: BoundProjectPublication) => ({
          moduleId: publication.receipt.versionId,
          acceptedRevisionId: selectorFor(publication).acceptedRevisionId,
          acceptedRecordId: selectorFor(publication).acceptedRecordId,
        });
        const expectedActivations = [activation(prior)];
        let priorActive = baseline;
        let priorTitle = "baseline";
        for (const [transition, successor] of [
          ["additive", t10Additive],
          ["destructive", t10Destructive],
        ] as const) {
          candidate = successor;
          injected = false;
          const priorOrigin = await endpointOf(priorActive);
          const priorManifest = priorActive.active.manifest as LocalProcessResourceManifestV2;
          const nextTitle = `after-${transition}`;

          const activated = await service.reconcileAccepted(candidate, selectorFor(candidate));
          if (probeFailure !== undefined) throw probeFailure;
          expect(activated.ok, JSON.stringify(activated)).toBe(true);
          if (!activated.ok) throw new Error(activated.detail);
          expect(injected).toBe(true);
          const committed = committedCatalog;
          if (committed === undefined) throw new Error("T0 committed activation was not observed");
          const afterActivation = await readCatalog();
          expectedActivations.push(activation(candidate));
          expect(committed.activations).toEqual(expectedActivations);
          expect(committed.taskColumns).toEqual(
            expect.arrayContaining(["title", "note", "archivedAt"]),
          );
          expect(committed.companies).toEqual([{ id: T10_COMPANY_ID, name: "T0 company" }]);
          expect(committed.tasks).toEqual([
            {
              id: T10_TASK_ID,
              title: priorTitle,
              status: "open",
              amount: 7,
              company: T10_COMPANY_ID,
            },
          ]);
          expect(committed.retained).toEqual(
            transition === "additive" ? [] : [{ entity: "task", field: "note" }],
          );
          expect(afterActivation).toEqual(committed);
          await expect(
            queryNative(priorOrigin, t10Routes(prior).listTasks, ["t0"]),
          ).resolves.toMatchObject({ body: [{ id: T10_TASK_ID, title: priorTitle }] });
          await expectCommittedWrite(priorOrigin, priorManifest, t10Routes(prior).updateTask, {
            id: T10_TASK_ID,
            title: nextTitle,
          });
          await expect(
            queryNative(priorOrigin, t10Routes(prior).listTasks, ["t0"]),
          ).resolves.toMatchObject({ body: [{ id: T10_TASK_ID, title: nextTitle }] });
          expect(await state.read()).toMatchObject({
            phase: {
              kind: "active",
              active: { publication: { acceptedVersionId: candidate.receipt.versionId } },
            },
          });

          // The already-committed exact activation is idempotent: retry does
          // not replay it or lose either overlapping write.
          const retried = await service.reconcileAccepted(candidate, selectorFor(candidate));
          expect(retried.ok, JSON.stringify(retried)).toBe(true);
          if (!retried.ok) throw new Error(retried.detail);
          await expect(
            queryNative(
              await endpointOf(retried),
              t10Routes(candidate).listTasks,
              ["t0"],
              (retried.active.manifest as LocalProcessResourceManifestV2).token,
            ),
          ).resolves.toMatchObject({
            body: [{ id: T10_TASK_ID, title: nextTitle }],
          });
          const final = await readCatalog();
          expect(final.activations).toEqual(committed.activations);
          expect(final.taskColumns).toEqual(committed.taskColumns);
          expect(final.retained).toEqual(committed.retained);
          expect(final.shapes).toEqual(committed.shapes);
          expect(final.tasks).toEqual([{ ...committed.tasks[0]!, title: nextTitle }]);
          priorActive = retried;
          prior = candidate;
          priorTitle = nextTitle;
        }
        await expect(service.stop()).resolves.toMatchObject({ ok: true });
      } catch (error) {
        primaryFailure = error;
        throw error;
      } finally {
        await cleanupT10WithoutMasking(primaryFailure, [
          async () => {
            const stopped = await service.stop();
            if (!stopped.ok) throw new Error(`T0 teardown refused: ${JSON.stringify(stopped)}`);
          },
          () => discardProjectDatabase(managedInfrastructure ?? pgliteInfrastructure!),
        ]);
      }
    }, 120_000);

    test("reverts a retained column with old values and newer rows across restart", async () => {
      const { project, lease } = await projectFixture(vehicle.kind);
      const portForGeneration = await generationPorts(5);
      const state = new MemoryProjectLifecycleStore();
      const managedInfrastructure =
        vehicle.kind === "postgres-managed"
          ? new ManagedPostgresInfrastructure({
              project,
              environment: "production",
              mintProjectInstanceId: () => `local-app:revert-${String(process.pid)}`,
            })
          : undefined;
      const pgliteInfrastructure =
        vehicle.kind === "pglite"
          ? new PgliteInfrastructure({
              project,
              lease,
              workerEntryPath: join(
                TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot,
                "dist/pglite-worker.js",
              ),
              readinessTimeoutMs: 60_000,
              mintProjectInstanceId: () => `local-app:revert-${String(process.pid)}`,
            })
          : undefined;
      const processLifecycle = lifecycle(project, lease, state, portForGeneration, {
        readinessTimeoutMs: 60_000,
        ...(managedInfrastructure === undefined
          ? {
              borrowedPglite: () => pgliteInfrastructure!.binding(),
              validateBorrowedPgliteManifest: (
                binding: Parameters<PgliteInfrastructure["validateRetainedBinding"]>[0],
              ) => pgliteInfrastructure!.validateRetainedBinding(binding),
              resolveShapeActivationRefs: (entities, refs) =>
                pgliteInfrastructure!.withDatabasePort((database) =>
                  resolveProjectServiceShapeActivationRefs(database, entities, refs),
                ),
            }
          : {
              managedDatabase: () => managedInfrastructure.connection(),
              resolveShapeActivationRefs: async (entities, refs) => {
                const connection = await managedInfrastructure.connection();
                return withProjectServiceManagedDatabasePort(connection, (database) =>
                  resolveProjectServiceShapeActivationRefs(database, entities, refs),
                );
              },
            }),
      });
      const service =
        managedInfrastructure === undefined
          ? createProjectPgliteLifecycle({
              project,
              lease,
              publicationAt: storedPublicationAt,
              portForGeneration,
              infrastructure: pgliteInfrastructure!,
              processLifecycle,
            })
          : createProjectManagedPostgresLifecycle({
              project,
              environment: "production",
              lease,
              publicationAt: storedPublicationAt,
              lifecycleStore: state,
              portForGeneration,
              serverHostChildEntryPath,
              infrastructure: managedInfrastructure,
              processLifecycle,
            });
      const newerTaskId = "00000000-0000-8000-8000-0000000000a3";
      let primaryFailure: unknown;
      try {
        const additive = await service.reconcileAccepted(t10Additive, selectorFor(t10Additive));
        expect(additive.ok, JSON.stringify(additive)).toBe(true);
        if (!additive.ok) throw new Error(additive.detail);
        const additiveManifest = additive.active.manifest as LocalProcessResourceManifestV2;
        const additiveOrigin = await endpointOf(additive);
        const additiveRoutes = t10Routes(t10Additive);
        await expectCommittedWrite(additiveOrigin, additiveManifest, additiveRoutes.insertCompany, {
          id: T10_COMPANY_ID,
          name: "revert company",
        });
        await expectCommittedWrite(additiveOrigin, additiveManifest, additiveRoutes.insertTask, {
          id: T10_TASK_ID,
          title: "retained row",
          status: "open",
          amount: 7,
          company: T10_COMPANY_ID,
        });
        await service.withDatabasePort((port) =>
          port.transaction((session) =>
            session.execute({
              sql: "update public.task set note = $1 where id = $2",
              params: ["retained note", T10_TASK_ID],
              result: "affected-rows",
            }),
          ),
        );
        const removed = await service.reconcileAccepted(
          t10Destructive,
          selectorFor(t10Destructive),
        );
        expect(removed.ok, JSON.stringify(removed)).toBe(true);
        if (!removed.ok) throw new Error(removed.detail);
        const removedManifest = removed.active.manifest as LocalProcessResourceManifestV2;
        await expectCommittedWrite(
          await endpointOf(removed),
          removedManifest,
          t10Routes(t10Destructive).insertTask,
          {
            id: newerTaskId,
            title: "newer row",
            status: "open",
            amount: 8,
            company: T10_COMPANY_ID,
          },
        );
        const reverted = await service.reconcileAccepted(
          t10AdditiveRestored,
          selectorFor(t10AdditiveRestored),
        );
        expect(reverted.ok, JSON.stringify(reverted)).toBe(true);
        if (!reverted.ok) throw new Error(reverted.detail);
        const revertedManifest = reverted.active.manifest as LocalProcessResourceManifestV2;
        const revertedOrigin = await endpointOf(reverted);
        await expect(
          queryNative(revertedOrigin, additiveRoutes.listTasks, ["revert"], revertedManifest.token),
        ).resolves.toMatchObject({
          body: expect.arrayContaining([
            expect.objectContaining({ id: T10_TASK_ID, title: "retained row" }),
            expect.objectContaining({ id: newerTaskId, title: "newer row" }),
          ]),
        });
        await expect(
          service.withDatabasePort((port) =>
            port.transaction((session) =>
              session.execute({
                sql: "select id, note from public.task order by id",
                params: [],
                result: "rows",
              }),
            ),
          ),
        ).resolves.toMatchObject({
          rows: [
            { id: T10_TASK_ID, note: "retained note" },
            { id: newerTaskId, note: null },
          ],
        });
        await expectCommittedWrite(revertedOrigin, revertedManifest, additiveRoutes.updateTask, {
          id: newerTaskId,
          title: "newer row after revert",
        });
        expect(
          (
            await (managedInfrastructure === undefined
              ? pgliteInfrastructure!.withDatabasePort(readDatabasePortCatalog)
              : readManagedPostgresCatalog(await managedInfrastructure.connection()))
          ).retained,
        ).toEqual([]);
        await expect(service.stop()).resolves.toMatchObject({ ok: true });
        const restarted = await service.reconcileAccepted(
          t10AdditiveRestored,
          selectorFor(t10AdditiveRestored),
        );
        expect(restarted.ok, JSON.stringify(restarted)).toBe(true);
        if (!restarted.ok) throw new Error(restarted.detail);
        await expect(
          queryNative(
            await endpointOf(restarted),
            additiveRoutes.listTasks,
            ["restarted-revert"],
            (restarted.active.manifest as LocalProcessResourceManifestV2).token,
          ),
        ).resolves.toMatchObject({
          body: expect.arrayContaining([
            expect.objectContaining({ id: T10_TASK_ID, title: "retained row" }),
            expect.objectContaining({ id: newerTaskId, title: "newer row after revert" }),
          ]),
        });
      } catch (error) {
        primaryFailure = error;
        throw error;
      } finally {
        await cleanupT10WithoutMasking(primaryFailure, [
          async () => {
            const stopped = await service.stop();
            if (!stopped.ok) throw new Error(`revert teardown refused: ${JSON.stringify(stopped)}`);
          },
          () => discardProjectDatabase(managedInfrastructure ?? pgliteInfrastructure!),
        ]);
      }
    }, 80_000);

    test("preserves CRUD and schema changes through a populated restart", async () => {
      const snapshot = await runT10PhysicalJourney(vehicle.kind);
      t10Snapshots.set(vehicle.kind, {
        emptyActivations: snapshot.emptyActivations.length,
        finalActivations: snapshot.final.activations.map((row) => ({
          acceptedRevisionId: row.acceptedRevisionId,
          acceptedRecordId: row.acceptedRecordId,
        })),
        namespaces: snapshot.final.namespaces,
        publicTables: snapshot.final.publicTables.filter(
          (name) => name === "company" || name === "task",
        ),
        companies: snapshot.final.companies,
        tasks: snapshot.final.tasks,
        facts: snapshot.final.facts,
        retained: snapshot.final.retained,
        shapes: snapshot.final.shapes,
        diagnostics: snapshot.diagnostics,
        queries: snapshot.queries,
      });
      expect(snapshot.final.namespaces).toEqual(["public", "karst"].sort());
      expect(snapshot.diagnostics).toHaveLength(2);
    }, 900_000);
  });

  it.runIf(DOCKER_PROOFS)("B T10 PGlite and managed-Postgres committed results correspond", () => {
    const pglite = t10Snapshots.get("pglite");
    const postgres = t10Snapshots.get("postgres-managed");
    expect(pglite).toBeDefined();
    expect(postgres).toBeDefined();
    expect(pglite).toEqual(postgres);
  });

  it.runIf(DOCKER_PROOFS)(
    "B T10 managed child exposes its checked query through the anonymous perimeter",
    async () => {
      const { project, lease } = await projectFixture("postgres-managed");
      const infrastructure = new ManagedPostgresInfrastructure({
        project,
        environment: "production",
        mintProjectInstanceId: () => `local-app:t10-perimeter-${String(process.pid)}`,
      });
      const [port] = await ports(1);
      const lifecycleStore = new MemoryProjectLifecycleStore();
      const processLifecycle = lifecycle(project, lease, lifecycleStore, () => port!, {
        readinessTimeoutMs: 60_000,
        managedDatabase: () => infrastructure.connection(),
      });
      const service = createProjectManagedPostgresLifecycle({
        project,
        environment: "production",
        lease,
        publicationAt: storedPublicationAt,
        lifecycleStore,
        portForGeneration: () => port!,
        serverHostChildEntryPath,
        infrastructure,
        processLifecycle,
      });
      let primaryFailure: unknown;
      try {
        const launched = await service.reconcileAccepted(t10First, selectorFor(t10First));
        expect(launched.ok, JSON.stringify(launched)).toBe(true);
        if (!launched.ok) return;
        const manifest = launched.active.manifest as LocalProcessResourceManifestV2;
        expect(manifest.resources.database.kind).toBe("borrowed-managed-postgres");
        await expect(
          queryNative(await endpointOf(launched), t10Routes(t10First).listTasks, ["t10"]),
        ).resolves.toMatchObject({ body: [] });
      } catch (error) {
        primaryFailure = error;
        throw error;
      } finally {
        await cleanupT10WithoutMasking(primaryFailure, [
          async () => {
            const stopped = await service.stop();
            if (!stopped.ok)
              throw new Error(`managed perimeter teardown refused: ${JSON.stringify(stopped)}`);
          },
          () => discardProjectDatabase(infrastructure),
        ]);
      }
    },
    180_000,
  );

  // Security finding triage: FIX NOW. The managed binding is an authenticated
  // child chokepoint, so a mismatched outer carrier must stop before main/listen.
  it.runIf(DOCKER_PROOFS)(
    "B T10 managed child refuses a mismatched database binding before main or listen",
    async () => {
      const { project, lease } = await projectFixture("postgres-managed");
      const infrastructure = new ManagedPostgresInfrastructure({
        project,
        environment: "production",
        mintProjectInstanceId: () => `local-app:t10-binding-${String(process.pid)}`,
      });
      const [port] = await ports(1);
      const checkpoints: LocalProcessLifecycleCheckpoint[] = [];
      const lifecycleStore = new MemoryProjectLifecycleStore();
      const processLifecycle = lifecycle(project, lease, lifecycleStore, () => port!, {
        readinessTimeoutMs: 60_000,
        managedDatabase: () => infrastructure.connection(),
        dependencies: {
          checkpoint: async (point, manifest) => {
            checkpoints.push(point);
            if (point !== "owner-durable-before-gate") return;
            const payload = JSON.parse(
              await readFile(join(project.root, manifest.payloadPath), "utf8"),
            ) as Record<string, unknown>;
            const database = payload["database"] as Record<string, unknown>;
            payload["database"] = {
              ...database,
              projectInstanceId: "local-app:mismatched-managed-child",
            };
            await writeFile(
              join(project.root, manifest.payloadPath),
              `${JSON.stringify(payload)}\n`,
            );
          },
        },
      });
      const service = createProjectManagedPostgresLifecycle({
        project,
        environment: "production",
        lease,
        publicationAt: storedPublicationAt,
        lifecycleStore,
        portForGeneration: () => port!,
        serverHostChildEntryPath,
        infrastructure,
        processLifecycle,
      });
      let primaryFailure: unknown;
      try {
        const refused = await service.reconcileAccepted(t10First, selectorFor(t10First));
        expect(refused).toMatchObject({
          ok: false,
          code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
          reason: "candidate-failed",
          priorActiveRetained: false,
        });
        if (refused.ok) throw new Error("mismatched managed binding unexpectedly launched");
        expect(refused.detail).toContain(
          "project-service managed database differs from authenticated launch",
        );
        expect(checkpoints).toContain("database-open-before");
        expect(checkpoints).not.toContain("database-open-after");
        expect(checkpoints).not.toContain("shape-listen-ready");
        await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
      } catch (error) {
        primaryFailure = error;
        throw error;
      } finally {
        await cleanupT10WithoutMasking(primaryFailure, [
          async () => {
            const stopped = await service.stop();
            if (!stopped.ok)
              throw new Error(`managed binding teardown refused: ${JSON.stringify(stopped)}`);
          },
          () => discardProjectDatabase(infrastructure),
        ]);
      }
    },
    180_000,
  );

  it.runIf(DOCKER_PROOFS)(
    "B T10 overlapping publishers refuse the activation-write loser on managed Postgres",
    async () => {
      const publisherA = await projectFixture("postgres-managed");
      const publisherB = await projectFixture("postgres-managed");
      const infrastructure = new ManagedPostgresInfrastructure({
        project: publisherA.project,
        environment: "production",
        mintProjectInstanceId: () => `local-app:t10-overlap-${String(process.pid)}`,
        sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds + 100)),
      });
      const [portForGenerationA, portForGenerationB] = await Promise.all([
        generationPorts(2),
        generationPorts(2),
      ]);
      const reachedActivation = new Set<"A" | "B">();
      let raceArmed = false;
      let releaseActivation: () => void = () => undefined;
      let activationBarrier = Promise.resolve();
      const checkpoints = new Map<"A" | "B", LocalProcessLifecycleCheckpoint[]>([
        ["A", []],
        ["B", []],
      ]);
      const raceManifests = new Map<"A" | "B", LocalProcessResourceManifestV2>();
      const managedService = (
        publisher: Awaited<ReturnType<typeof projectFixture>>,
        name: "A" | "B",
        portForGeneration: (generation: number) => number,
      ) => {
        const lifecycleStore = new MemoryProjectLifecycleStore();
        const processLifecycle = lifecycle(
          publisher.project,
          publisher.lease,
          lifecycleStore,
          portForGeneration,
          {
            readinessTimeoutMs: 60_000,
            managedDatabase: () => infrastructure.connection(),
            dependencies: {
              checkpoint: async (point, manifest) => {
                checkpoints.get(name)!.push(point);
                if (!raceArmed || point !== "successor-reply-before") return;
                raceManifests.set(name, manifest);
                reachedActivation.add(name);
                if (reachedActivation.size === 2) releaseActivation();
                await activationBarrier;
              },
            },
          },
        );
        return Object.freeze({
          lifecycleStore,
          service: createProjectManagedPostgresLifecycle({
            project: publisher.project,
            environment: "production",
            lease: publisher.lease,
            publicationAt: storedPublicationAt,
            lifecycleStore,
            portForGeneration,
            serverHostChildEntryPath,
            infrastructure,
            processLifecycle,
          }),
        });
      };
      const publisherServiceA = managedService(publisherA, "A", portForGenerationA);
      const publisherServiceB = managedService(publisherB, "B", portForGenerationB);
      const serviceA = publisherServiceA.service;
      const serviceB = publisherServiceB.service;
      expect(publisherA.project.root).not.toBe(publisherB.project.root);
      expect(publisherA.project.karstDirectory).not.toBe(publisherB.project.karstDirectory);
      expect(publisherA.lease.socketPath).not.toBe(publisherB.lease.socketPath);
      expect(publisherServiceA.lifecycleStore.serializationKey).not.toBe(
        publisherServiceB.lifecycleStore.serializationKey,
      );
      let primaryFailure: unknown;
      try {
        await infrastructure.startAndProveReady();
        const baselineA = await serviceA.reconcileAccepted(t10First, selectorFor(t10First));
        expect(baselineA.ok, JSON.stringify(baselineA)).toBe(true);
        const baselineB = await serviceB.reconcileAccepted(t10First, selectorFor(t10First));
        expect(baselineB.ok, JSON.stringify(baselineB)).toBe(true);
        if (!baselineA.ok || !baselineB.ok) return;
        const baselineManifestA = baselineA.active.manifest as LocalProcessResourceManifestV2;
        const baselineManifestB = baselineB.active.manifest as LocalProcessResourceManifestV2;
        expect(baselineManifestA.resources.database).toEqual(baselineManifestB.resources.database);
        expect(dirname(baselineManifestA.payloadPath)).not.toBe(
          dirname(baselineManifestB.payloadPath),
        );
        // The exact-schema baseline makes control-plane/projection DDL a no-op, so each
        // successor activates inline and writes its version-activation row after the reply.
        // Both children are held before that reply: both have read the same prior activation,
        // and neither has taken the entity locks that serialize the two row writes.
        expect(t10OverlapFirst.receipt.versionId).toBe(t10OverlapSecond.receipt.versionId);
        expect(t10OverlapFirst.receipt.versionId).not.toBe(t10First.receipt.versionId);
        expect(selectorFor(t10OverlapFirst)).not.toEqual(selectorFor(t10OverlapSecond));
        expect(canonicalShapesForPublishedProject(t10OverlapFirst)).toEqual(
          canonicalShapesForPublishedProject(t10OverlapSecond),
        );
        checkpoints.get("A")!.length = 0;
        checkpoints.get("B")!.length = 0;
        activationBarrier = new Promise<void>((resolve) => {
          releaseActivation = resolve;
        });
        raceArmed = true;
        const [left, right] = await Promise.allSettled([
          serviceA.reconcileAccepted(t10OverlapFirst, selectorFor(t10OverlapFirst)),
          serviceB.reconcileAccepted(t10OverlapSecond, selectorFor(t10OverlapSecond)),
        ]);
        const leftWon = left.status === "fulfilled" && left.value.ok;
        const rightWon = right.status === "fulfilled" && right.value.ok;
        expect(Number(leftWon) + Number(rightWon), JSON.stringify({ left, right })).toBe(1);
        expect(reachedActivation).toEqual(new Set(["A", "B"]));
        expect(raceManifests.get("A")?.resources.database).toEqual(
          raceManifests.get("B")?.resources.database,
        );
        expect(dirname(raceManifests.get("A")!.payloadPath)).not.toBe(
          dirname(raceManifests.get("B")!.payloadPath),
        );
        const loser = leftWon ? right : left;
        expect(loser.status).toBe("fulfilled");
        if (loser.status !== "fulfilled") throw loser.reason;
        expect(loser.value).toMatchObject({
          ok: false,
          code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
          reason: "record-conflict",
          priorActiveRetained: true,
        });
        if (loser.value.ok) throw new Error("overlap loser unexpectedly activated");
        expect(loser.value.detail).toContain(
          "KST_DATABASE_EXECUTION_FAILED: version activation selector conflicts with the accepted row",
        );
        const winner = (leftWon ? left : right) as PromiseFulfilledResult<
          Awaited<ReturnType<typeof serviceA.reconcileAccepted>>
        >;
        if (!winner.value.ok) return;
        const winningPublication = leftWon ? t10OverlapFirst : t10OverlapSecond;
        await infrastructure.startAndProveReady();
        const catalog = await readManagedPostgresCatalog(await infrastructure.connection());
        expect(
          catalog.activations.filter((row) => row.moduleId === t10OverlapFirst.receipt.versionId),
        ).toEqual([
          {
            moduleId: winningPublication.receipt.versionId,
            acceptedRevisionId: selectorFor(winningPublication).acceptedRevisionId,
            acceptedRecordId: selectorFor(winningPublication).acceptedRecordId,
          },
        ]);
        expect(catalog.publicTables).toEqual(expect.arrayContaining(["company", "task"]));
        expect(catalog.shapes).toEqual(canonicalShapesForPublishedProject(winningPublication));
        const winnerName = leftWon ? "A" : "B";
        const loserName = leftWon ? "B" : "A";
        expect(checkpoints.get(winnerName)).toContain("shape-activation-insert-before");
        expect(checkpoints.get(winnerName)).not.toContain("shape-activation-insert-conflict");
        expect(checkpoints.get(loserName)).toContain("shape-activation-insert-before");
        expect(checkpoints.get(loserName)).toContain("shape-activation-insert-conflict");
      } catch (error) {
        primaryFailure = error;
        throw error;
      } finally {
        await cleanupT10WithoutMasking(primaryFailure, [
          async () => {
            const stopped = await serviceA.stop();
            if (!stopped.ok)
              throw new Error(`publisher A teardown refused: ${JSON.stringify(stopped)}`);
          },
          async () => {
            const stopped = await serviceB.stop();
            if (!stopped.ok)
              throw new Error(`publisher B teardown refused: ${JSON.stringify(stopped)}`);
          },
          () => discardProjectDatabase(infrastructure),
        ]);
      }
    },
    240_000,
  );
});
