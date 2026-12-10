// Local-process lifecycle: project PGlite ownership, successor handoff, and closure.
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { resolveProjectServiceShapeActivationRefs } from "@karst/app-host/project-database";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import {
  FsProjectLifecycleStore,
  MemoryProjectLifecycleStore,
  PRODUCTION_HOST_PROCESS_TENANT_ID,
  proveManifestBoundProcessState,
  type LocalProcessResourceManifestV2,
} from "../src/local-process-lifecycle.js";
import { ownLocalProcessManifest } from "../src/local-process-manifest.js";
import type { ProjectLifecycleRecordV2 } from "../src/project-lifecycle.js";
import { inspectStoppedProject } from "../src/inspect-stopped.js";
import {
  PgliteInfrastructure,
  createProjectPgliteLifecycle,
} from "../src/pglite-infrastructure.js";
import {
  LOCAL_STORAGE_QUOTA,
  localStorageConfiguration,
} from "../../app-host/src/local-storage.js";
import { mintStorageGrant } from "../../app-host/src/storage-grant-policy.js";
import { TEST_INSTALLED_RUNTIME_AUTHORITY } from "./project-dependencies-fixture.js";
import {
  useLocalProcessSuite,
  close,
  customProcess,
  endpointOf,
  first,
  generationPorts,
  heldTransactionFirst,
  heldTransactionNoteRemoved,
  invalidServerSuccessor,
  isolatedRealHostProcess,
  lifecycle,
  lifecycles,
  listen,
  nativeArtifactOf,
  nativeFirst,
  nativeSecond,
  pgliteLifecycle,
  ports,
  projectFixture,
  postNative,
  storedPublicationAt,
  queryNative,
  realHostProcess,
  schemaFirst,
  schemaFirstText,
  interpretedCalled,
  schemaSecond,
  selectorFor,
  waitUntilAsync,
} from "./local-process-fixture.js";
import { observeChildWorkCounters } from "./host-work-counters.js";

useLocalProcessSuite([
  "first",
  "invalidServerSuccessor",
  "schemaFirst",
  "schemaFirstText",
  "schemaSecond",
  "nativeFirst",
  "nativeSecond",
  "heldTransactionFirst",
  "heldTransactionNoteRemoved",
  "interpretedCalled",
]);

/**
 * An interpreted first server's preview on this fixture: after the attach, the host holds it for
 * the app's ES module, which boots only at a save.
 */
const ESM_HELD = { kind: "held", reason: "esm-module" };

describe("project local-process lifecycle", () => {
  it("keeps PGlite lazy for a client-only application and retains it after invalid server admission", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const service = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      () => port!,
      { readinessTimeoutMs: 15_000 },
    );

    const opening = await service.reconcileAccepted(first, selectorFor(first));
    expect(opening.ok, JSON.stringify(opening)).toBe(true);
    if (!opening.ok) return;
    expect((opening.active.manifest as LocalProcessResourceManifestV2).resources.database).toEqual({
      kind: "absent",
    });
    await expect(service.inspectDatabaseState()).resolves.toBe("configured-not-started");
    await expect(stat(join(project.karstDirectory, "runtime", "pglite"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    // No database means no stored object, and a write refuses with a coded diagnostic.
    const origin = await endpointOf(opening);
    const missingBlob = await fetch(`${origin}/storage/${"a".repeat(64)}`);
    expect(missingBlob.status).toBe(404);
    expect(await missingBlob.json()).toMatchObject({
      code: "KST_STORAGE_ACCESS_DENIED",
      reason: "not-found",
    });
    const upload = await fetch(`${origin}/storage`, { method: "POST", body: "bytes" });
    expect(upload.status).toBe(409);
    expect(await upload.json()).toMatchObject({
      code: "KST_STORAGE_REQUEST_INVALID",
      fault: "user",
      repair: { id: "correct-storage-request", params: { reason: "no-project-database" } },
    });
    await expect(stat(join(project.karstDirectory, "storage"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const startedAt = Date.now();
    const refused = await service.reconcileAccepted(
      invalidServerSuccessor,
      selectorFor(invalidServerSuccessor),
    );
    expect(refused).toMatchObject({
      ok: false,
      reason: "candidate-failed",
      priorActiveRetained: true,
    });
    expect(Date.now() - startedAt).toBeLessThan(14_000);
    await expect(
      fetch(`${await endpointOf(opening)}/health`, {
        headers: {
          authorization: `Bearer ${(opening.active.manifest as LocalProcessResourceManifestV2).token}`,
        },
      }).then((response) => response.json()),
    ).resolves.toMatchObject({ serving: first.receipt.versionId });
  }, 30_000);

  it("starts a needed database before reconcile, keeps an existing one attached and stores a first upload", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    let launches = 0;
    const counted = {
      dependencies: {
        checkpoint: async (point: string) => {
          if (point === "launch-intent") launches += 1;
        },
      },
    };
    const service = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      () => port!,
      counted,
    );
    // Opening, or accepting a client-only image, starts no database where none exists.
    service.prepareDatabase();
    service.prepareDatabase(first.receipt);
    await service.inspectSettled();
    expect(launches).toBe(0);
    await expect(service.inspectDatabaseState()).resolves.toBe("configured-not-started");
    // An image with collections starts it before any reconcile; the next reconcile joins that start.
    service.prepareDatabase(schemaFirst.receipt);
    await waitUntilAsync(async () => launches === 1, 30_000);
    const opening = await service.reconcileAccepted(first, selectorFor(first));
    expect(opening.ok, JSON.stringify(opening)).toBe(true);
    if (!opening.ok) return;
    expect(launches).toBe(1);
    // The existing database stays attached to a client-only image: its stored files stay readable.
    expect(
      (opening.active.manifest as LocalProcessResourceManifestV2).resources.database,
    ).toMatchObject({ kind: "borrowed-pglite" });
    expect((await stat(join(project.karstDirectory, "storage", "signing.json"))).mode & 0o777).toBe(
      0o600,
    );
    const origin = await endpointOf(opening);
    const signing = await localStorageConfiguration(project.root);
    const { token } = await mintStorageGrant({
      tenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      principal: null,
      policy: { accept: "image/png", maxBytes: 1_000 },
      quota: LOCAL_STORAGE_QUOTA,
      nowMs: Date.now(),
      jti: globalThis.crypto.randomUUID(),
      rows: await signing.storageSigning!.store.allJwks(),
      secret: signing.storageSigning!.secret,
    });
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
    const upload = await fetch(`${origin}/storage`, {
      method: "POST",
      headers: { "content-type": "image/png", "x-karst-grant": token },
      body: png,
    });
    const uploaded = (await upload.json()) as { readonly value: { readonly ref: string } };
    expect(upload.status, JSON.stringify(uploaded)).toBe(200);
    const download = await fetch(`${origin}/storage/${uploaded.value.ref}`, {
      headers: { "x-karst-grant": token },
    });
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(png);
    // A restarted service starts the existing database at open, before any accepted image.
    await expect(service.stop()).resolves.toMatchObject({ ok: true });
    const restarted = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      () => port!,
      counted,
    );
    restarted.prepareDatabase();
    await restarted.inspectSettled();
    expect(launches).toBe(2);
    await expect(restarted.inspectDatabaseState()).resolves.toBe("running");
  }, 60_000);

  it("launches a fresh schema project's host while its new PGlite worker starts, and a stop then waits for both", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const order: string[] = [];
    let hostPid: number | undefined;
    let stopping: Promise<unknown> | undefined;
    let releaseWorker!: () => void;
    const workerHeld = new Promise<void>((resolve) => {
      releaseWorker = resolve;
    });
    // A host launched only after the worker is ready would wait this long, and the order fails.
    const fallback = setTimeout(releaseWorker, 10_000);
    const service = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      () => port!,
      {
        onHostProcessCreated: (processId) => {
          hostPid = processId;
          order.push("host-launch");
          // A stop during the overlap waits for the reconcile, then stops the host and the worker.
          stopping = service.stop();
          releaseWorker();
        },
        dependencies: {
          checkpoint: async (point: string) => {
            if (point === "gate-open") await workerHeld;
            if (point === "ready") order.push("database-ready");
          },
        },
      },
    );
    try {
      const opening = await service.reconcileAccepted(schemaFirst, selectorFor(schemaFirst));
      expect(opening.ok, JSON.stringify(opening)).toBe(true);
      if (!opening.ok) return;
      expect(order).toEqual(["host-launch", "database-ready"]);
      const manifest = opening.active.manifest as LocalProcessResourceManifestV2;
      expect(manifest.resources.database).toMatchObject({ kind: "borrowed-pglite" });
      expect(manifest.predecessor).toBeUndefined();
      await expect(stopping).resolves.toMatchObject({ ok: true });
      expect(() => process.kill(hostPid!, 0)).toThrow();
      await expect(service.inspectDatabaseState()).resolves.toBe("stopped");
    } finally {
      clearTimeout(fallback);
    }
  }, 60_000);

  it("refuses a fresh launch whose new PGlite worker fails after its host started, removes the host, and retries", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const hostPids: number[] = [];
    let hostStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      hostStarted = resolve;
    });
    const fallback = setTimeout(hostStarted, 10_000);
    let failWorker = true;
    const service = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      () => port!,
      {
        onHostProcessCreated: (processId) => {
          hostPids.push(processId);
          hostStarted();
        },
        dependencies: {
          checkpoint: async (point: string) => {
            if (point !== "gate-open" || !failWorker) return;
            failWorker = false;
            await started;
            throw new Error("worker start refused by the test");
          },
        },
      },
    );
    try {
      const refused = await service.reconcileAccepted(schemaFirst, selectorFor(schemaFirst));
      expect(refused).toMatchObject({
        ok: false,
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        reason: "runtime-unproved",
      });
      expect(JSON.stringify(refused)).toContain("PGlite worker start failed");
      expect(hostPids).toHaveLength(1);
      expect(() => process.kill(hostPids[0]!, 0)).toThrow();
      const retried = await service.reconcileAccepted(schemaFirst, selectorFor(schemaFirst));
      expect(retried.ok, JSON.stringify(retried)).toBe(true);
      expect(hostPids).toHaveLength(2);
    } finally {
      clearTimeout(fallback);
    }
  }, 60_000);

  it("refuses a fresh launch whose host fails while its PGlite worker starts with the host's own failure and stderr", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    let hostExited!: () => void;
    const exited = new Promise<void>((resolve) => {
      hostExited = resolve;
    });
    let holdWorker = true;
    // The host passes its gate, then faults before its database is admitted: it reports a coded
    // failure on readiness and a line on stderr, then dies. (`process.exit` would wait on the
    // fixture's pending lifeline read.)
    const program = `writeSync(2, "HOST_FAULT_STDERR\\n");
      writeSync(3, JSON.stringify({ revision: 1, kind: "failure", token, processId: process.pid,
        generation: Number(generationText), manifestDigest, versionId,
        diagnostic: { code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN", fault: "system", message: "host faulted before its database" } }) + "\\n");
      process.kill(process.pid, "SIGKILL");`;
    const service = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      () => port!,
      {
        processDependencies: {
          launch: (input) => {
            const launched = customProcess(program, input);
            void launched.child.exit.then(() => hostExited());
            return launched;
          },
        },
        dependencies: {
          checkpoint: async (point: string) => {
            if (point !== "gate-open" || !holdWorker) return;
            holdWorker = false;
            // The worker is held until well after the host died, so the lifecycle sees the exit.
            await exited;
            await new Promise((resolve) => setTimeout(resolve, 500));
          },
        },
      },
    );
    const refused = await service.reconcileAccepted(schemaFirst, selectorFor(schemaFirst));
    expect(refused).toMatchObject({ ok: false, code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN" });
    expect(JSON.stringify(refused)).toContain("host faulted before its database");
    expect(JSON.stringify(refused)).toContain("HOST_FAULT_STDERR");
  }, 60_000);

  it("preserves project PGlite across a stopped schema successor bound to its predecessor and restart", async () => {
    const { project, lease } = await projectFixture();
    const portForGeneration = await generationPorts(3);
    const state = new FsProjectLifecycleStore(
      join(project.karstDirectory, "state", "lifecycle", "local-process.json"),
    );
    const pgliteDir = join(project.karstDirectory, "runtime", "pglite");
    const firstService = pgliteLifecycle(project, lease, state, portForGeneration);
    const launched = await firstService.reconcileAccepted(schemaFirst, selectorFor(schemaFirst));
    expect(launched.ok, JSON.stringify(launched)).toBe(true);
    if (!launched.ok) return;
    expect(launched.active.manifest).toMatchObject({
      resources: {
        database: {
          kind: "borrowed-pglite",
          projectInstanceId: expect.stringMatching(/^local-app:/u),
        },
        schema: { kind: "pglite-schema" },
        container: { kind: "absent" },
      },
    });
    expect(
      (launched.active.manifest as LocalProcessResourceManifestV2).resources.database,
    ).toMatchObject({
      kind: "borrowed-pglite",
      projectInstanceId: expect.stringMatching(/^local-app:/u),
    });
    expect(
      (launched.active.readiness as { readonly evidence: { readonly pglite?: unknown } }).evidence
        .pglite,
    ).toBeDefined();
    await expect(fetch(`${await endpointOf(launched)}/health`)).resolves.toMatchObject({
      status: 200,
    });
    expect((await readdir(pgliteDir)).length).toBeGreaterThan(0);
    const priorEndpoint = await endpointOf(launched);
    // A stopped application starts its accepted successor bound to the database predecessor. The
    // live successor's unchanged database binding is "serializes an admitted predecessor write into a
    // PGlite successor handoff"; here the worker restarts under a new incarnation.
    await expect(firstService.stop()).resolves.toMatchObject({ ok: true, kind: "stopped" });
    const successor = await firstService.reconcileAccepted(schemaSecond, selectorFor(schemaSecond));
    expect(successor.ok, JSON.stringify(successor)).toBe(true);
    if (!successor.ok) return;
    const priorDatabase = (launched.active.manifest as LocalProcessResourceManifestV2).resources
      .database;
    if (priorDatabase.kind !== "borrowed-pglite")
      throw new Error("schema fixture did not borrow PGlite");
    expect(
      (successor.active.manifest as LocalProcessResourceManifestV2).resources.database,
    ).toMatchObject({
      kind: "borrowed-pglite",
      projectInstanceId: priorDatabase.projectInstanceId,
      resourceManifestDigest: priorDatabase.resourceManifestDigest,
    });
    // Owning an owned manifest returns it unchecked (warm); that holds because it is deeply frozen
    // and owning a copy of it (cold) gives an equal manifest.
    const owned = ownLocalProcessManifest(successor.active.manifest);
    expect(ownLocalProcessManifest(owned)).toBe(owned);
    const deeplyFrozen = (value: unknown): boolean =>
      typeof value !== "object" ||
      value === null ||
      (Object.isFrozen(value) && Object.values(value).every(deeplyFrozen));
    expect(deeplyFrozen(owned)).toBe(true);
    expect(ownLocalProcessManifest(structuredClone(owned))).toEqual(owned);
    const payload = JSON.parse(
      await readFile(
        join(
          project.root,
          (successor.active.manifest as LocalProcessResourceManifestV2).payloadPath,
        ),
        "utf8",
      ),
    ) as {
      readonly priorArtifact?: { readonly digest: string };
      readonly productionHostBootEnvelope: {
        readonly payload: { readonly projectShapeActivationInput: unknown };
      };
    };
    expect(payload.productionHostBootEnvelope.payload.projectShapeActivationInput).toMatchObject({
      expectedPriorActivation: {
        moduleId: schemaFirst.receipt.versionId,
        acceptedSelector: selectorFor(schemaFirst),
      },
    });
    // A new process proves the prior shapes from the predecessor artifact in its boot payload.
    expect(payload.priorArtifact?.digest).toBe(
      (successor.active.manifest as LocalProcessResourceManifestV2).predecessor?.artifactDigest,
    );
    expect((await readdir(pgliteDir)).length).toBeGreaterThan(0);
    await expect(firstService.stop()).resolves.toMatchObject({ ok: true });
    expect((await readdir(pgliteDir)).length).toBeGreaterThan(0);
    await expect(inspectStoppedProject(project)).resolves.toMatchObject({
      data: { database: { kind: "pglite", state: "stopped" } },
    });
    const persisted = new PGlite(pgliteDir);
    try {
      await persisted.waitReady;
      await expect(
        persisted.query(`select to_regclass('public.task') as relation`),
      ).resolves.toMatchObject({
        rows: [{ relation: expect.anything() }],
      });
    } finally {
      await persisted.close();
    }
    const resumed = pgliteLifecycle(project, lease, state, portForGeneration);
    const again = await resumed.reconcileAccepted(schemaSecond, selectorFor(schemaSecond));
    expect(again.ok, JSON.stringify(again)).toBe(true);
    if (!again.ok) return;
    await expect(fetch(`${await endpointOf(again)}/health`)).resolves.toMatchObject({
      status: 200,
    });
    await expect(resumed.stop()).resolves.toMatchObject({ ok: true });
    expect((await readdir(pgliteDir)).length).toBeGreaterThan(0);
    await expect(fetch(`${priorEndpoint}/health`)).rejects.toThrow();
  }, 90_000);

  it("stops an exact borrower before replacing a killed PGlite worker, probing only a worker it has not seen live", async () => {
    const { project, lease } = await projectFixture();
    const allocated = await ports(2);
    const state = new MemoryProjectLifecycleStore();
    let replacing = false;
    let replacementProved = false;
    let priorApplicationPid = 0;
    let priorOrigin = "";
    const infrastructure = new PgliteInfrastructure({
      project,
      lease,
      workerEntryPath: join(TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot, "dist/pglite-worker.js"),
      readinessTimeoutMs: 60_000,
      dependencies: {
        checkpoint: async (point, workerState) => {
          if (!replacing || point !== "launch-intent") return;
          expect(workerState.incarnation).toBeGreaterThan(1);
          await expect(stat(`/proc/${String(priorApplicationPid)}`)).rejects.toMatchObject({
            code: "ENOENT",
          });
          await expect(fetch(`${priorOrigin}/health`)).rejects.toThrow();
          replacementProved = true;
        },
      },
    });
    const processLifecycle = lifecycle(
      project,
      lease,
      state,
      (generation) => (generation === 1 ? allocated[0]! : allocated[1]!),
      {
        readinessTimeoutMs: 60_000,
        borrowedPglite: () => infrastructure.binding(),
        validateBorrowedPgliteManifest: (binding) =>
          infrastructure.validateRetainedBinding(binding),
        resolveShapeActivationRefs: (entities, refs) =>
          infrastructure.withDatabasePort((database) =>
            resolveProjectServiceShapeActivationRefs(database, entities, refs),
          ),
      },
    );
    const service = createProjectPgliteLifecycle({
      project,
      lease,
      publicationAt: storedPublicationAt,
      portForGeneration: (generation) => (generation === 1 ? allocated[0]! : allocated[1]!),
      infrastructure,
      processLifecycle,
    });
    lifecycles.push(service);
    const launched = await service.reconcileAccepted(schemaFirst, selectorFor(schemaFirst));
    expect(launched.ok, JSON.stringify(launched)).toBe(true);
    if (!launched.ok) return;
    const priorManifest = launched.active.manifest as LocalProcessResourceManifestV2;
    priorApplicationPid = (
      launched.active.readiness as {
        readonly evidence: { readonly responder: { readonly processId: number } };
      }
    ).evidence.responder.processId;
    priorOrigin = await endpointOf(launched);
    // The worker this service launched is live until it exits: a reconcile reads no record,
    // process or socket to prove it.
    let probes = 0;
    const inspect = infrastructure.inspect.bind(infrastructure);
    const ensure = infrastructure.ensure.bind(infrastructure);
    infrastructure.inspect = () => {
      probes += 1;
      return inspect();
    };
    infrastructure.ensure = (onLaunching) => {
      probes += 1;
      return ensure(onLaunching);
    };
    const again = await service.reconcileAccepted(schemaFirst, selectorFor(schemaFirst));
    expect(again.ok, JSON.stringify(again)).toBe(true);
    expect(probes).toBe(0);
    const workerState = JSON.parse(
      await readFile(
        join(project.karstDirectory, "state/lifecycle/pglite-infrastructure.json"),
        "utf8",
      ),
    ) as {
      readonly payload: {
        readonly phase: { readonly kind: string; readonly owner?: { readonly processId: number } };
      };
    };
    const workerPid = workerState.payload.phase.owner?.processId;
    if (workerState.payload.phase.kind !== "ready" || workerPid === undefined) {
      throw new Error("ready worker ownership is missing");
    }
    process.kill(workerPid, "SIGKILL");
    await waitUntilAsync(async () =>
      stat(`/proc/${String(workerPid)}`).then(
        () => false,
        (error: unknown) =>
          typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT",
      ),
    );
    replacing = true;
    const recovered = await service.reconcileAccepted(schemaFirst, selectorFor(schemaFirst));
    expect(recovered.ok, JSON.stringify(recovered)).toBe(true);
    if (!recovered.ok) return;
    expect(replacementProved).toBe(true);
    const recoveredManifest = recovered.active.manifest as LocalProcessResourceManifestV2;
    expect(recoveredManifest.pglite?.resourceManifestDigest).toBe(
      priorManifest.pglite?.resourceManifestDigest,
    );
    expect(recoveredManifest.pglite?.binding.incarnation).not.toBe(
      priorManifest.pglite?.binding.incarnation,
    );
    await expect(fetch(`${await endpointOf(recovered)}/health`)).resolves.toMatchObject({
      status: 200,
    });
    // The exit of the killed worker ended its live binding: that reconcile probed and replaced it.
    expect(probes).toBeGreaterThan(0);
    // A worker killed just before a save, its exit not yet delivered to this thread (blocking the
    // thread keeps it undelivered), is no live worker: the save probes and replaces it and serves
    // on the new incarnation, as when the exit was seen. That holds for a successor that changes
    // no shape (it runs no statement before its reply) and for one that changes the shape.
    let incarnation = recoveredManifest.pglite?.binding.incarnation;
    for (const successor of [schemaFirstText, schemaSecond]) {
      const current = JSON.parse(
        await readFile(
          join(project.karstDirectory, "state/lifecycle/pglite-infrastructure.json"),
          "utf8",
        ),
      ) as {
        readonly payload: { readonly phase: { readonly owner?: { readonly processId: number } } };
      };
      const pid = current.payload.phase.owner?.processId;
      if (pid === undefined) throw new Error("worker ownership is missing");
      process.kill(pid, "SIGKILL");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      const raced = await service.reconcileAccepted(successor, selectorFor(successor));
      expect(raced.ok, JSON.stringify(raced)).toBe(true);
      if (!raced.ok) return;
      const next = (raced.active.manifest as LocalProcessResourceManifestV2).pglite?.binding
        .incarnation;
      expect(next).not.toBe(incarnation);
      incarnation = next;
      await expect(fetch(`${await endpointOf(raced)}/health`)).resolves.toMatchObject({
        status: 200,
      });
    }
  }, 120_000);

  it("attaches PGlite to a client-only host at its first schema save, which keeps the host", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    await withAttachCounts(async (work) => {
      const service = pgliteLifecycle(
        project,
        lease,
        new MemoryProjectLifecycleStore(),
        () => port!,
      );
      const opening = await service.reconcileAccepted(first, selectorFor(first));
      expect(opening.ok, JSON.stringify(opening)).toBe(true);
      if (!opening.ok) return;
      const launched = opening.active.manifest as LocalProcessResourceManifestV2;
      expect(launched.resources.database).toEqual({ kind: "absent" });
      await expect(service.inspectDatabaseState()).resolves.toBe("configured-not-started");
      const saved = await service.reconcileAccepted(schemaFirst, selectorFor(schemaFirst));
      expect(saved.ok, JSON.stringify(saved)).toBe(true);
      if (!saved.ok) return;
      const manifest = saved.active.manifest as LocalProcessResourceManifestV2;
      expect(manifest.token).toBe(launched.token);
      expect(manifest.resources.database).toMatchObject({ kind: "borrowed-pglite" });
      expect(work["project-service.database-attach.save"]).toBe(1);
      expect(work["project-service.database-attach.failed"]).toBeUndefined();
      await expect(
        fetch(`${await endpointOf(saved)}/health`, {
          headers: { authorization: `Bearer ${manifest.token}` },
        }).then((response) => response.json()),
      ).resolves.toMatchObject({ serving: schemaFirst.receipt.versionId });
    });
  }, 60_000);

  it("starts PGlite once for a first server's preview on a client-only host, and a restart after its abort binds it", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    let launches = 0;
    const counted = {
      dependencies: {
        checkpoint: async (point: string) => {
          if (point === "launch-intent") launches += 1;
        },
      },
    };
    await withAttachCounts(async (work) => {
      const service = pgliteLifecycle(
        project,
        lease,
        new MemoryProjectLifecycleStore(),
        () => port!,
        counted,
      );
      const opening = await service.reconcileAccepted(first, selectorFor(first));
      expect(opening.ok, JSON.stringify(opening)).toBe(true);
      if (!opening.ok) return;
      expect(launches).toBe(0);
      const basis = service.previewBasis(first);
      expect(basis).toMatchObject({ recordId: null });
      const preview = () =>
        service.applyPreview(interpretedCalled, { epoch: "p0", callId: "call-p0", basis: basis! });
      await expect(preview()).resolves.toMatchObject(ESM_HELD);
      await expect(preview()).resolves.toMatchObject(ESM_HELD);
      expect(work["project-service.database-attach.preview"]).toBe(1);
      expect(launches).toBe(1);
      await expect(service.inspectDatabaseState()).resolves.toBe("running");
      await service.abortPreview("p0");
      // A cancelled preview leaves the data directory: the next launch binds it.
      await expect(service.stop()).resolves.toMatchObject({ ok: true });
      const restarted = pgliteLifecycle(
        project,
        lease,
        new MemoryProjectLifecycleStore(),
        () => port!,
        counted,
      );
      const reopened = await restarted.reconcileAccepted(first, selectorFor(first));
      expect(reopened.ok, JSON.stringify(reopened)).toBe(true);
      if (!reopened.ok) return;
      expect(
        (reopened.active.manifest as LocalProcessResourceManifestV2).resources.database,
      ).toMatchObject({ kind: "borrowed-pglite" });
    });
  }, 90_000);

  it("stops a host that attached PGlite without a save before replacing its killed worker", async () => {
    const { project, lease } = await projectFixture();
    const allocated = await ports(2);
    const service = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      (generation) => (generation === 1 ? allocated[0]! : allocated[1]!),
    );
    const opening = await service.reconcileAccepted(first, selectorFor(first));
    expect(opening.ok, JSON.stringify(opening)).toBe(true);
    if (!opening.ok) return;
    const priorManifest = opening.active.manifest as LocalProcessResourceManifestV2;
    const priorApplicationPid = (
      opening.active.readiness as {
        readonly evidence: { readonly responder: { readonly processId: number } };
      }
    ).evidence.responder.processId;
    const basis = service.previewBasis(first);
    await expect(
      service.applyPreview(interpretedCalled, { epoch: "p0", callId: "call-p0", basis: basis! }),
    ).resolves.toMatchObject(ESM_HELD);
    const workerState = JSON.parse(
      await readFile(
        join(project.karstDirectory, "state/lifecycle/pglite-infrastructure.json"),
        "utf8",
      ),
    ) as {
      readonly payload: {
        readonly phase: { readonly kind: string; readonly owner?: { readonly processId: number } };
      };
    };
    const workerPid = workerState.payload.phase.owner?.processId;
    if (workerState.payload.phase.kind !== "ready" || workerPid === undefined) {
      throw new Error("ready worker ownership is missing");
    }
    process.kill(workerPid, "SIGKILL");
    await waitUntilAsync(async () =>
      stat(`/proc/${String(workerPid)}`).then(
        () => false,
        (error: unknown) =>
          typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT",
      ),
    );
    // The client-only manifest names no database, but its host borrows the attached worker.
    const recovered = await service.reconcileAccepted(first, selectorFor(first));
    expect(recovered.ok, JSON.stringify(recovered)).toBe(true);
    if (!recovered.ok) return;
    await expect(stat(`/proc/${String(priorApplicationPid)}`)).rejects.toMatchObject({
      code: "ENOENT",
    });
    const recoveredManifest = recovered.active.manifest as LocalProcessResourceManifestV2;
    expect(recoveredManifest.token).not.toBe(priorManifest.token);
    expect(recoveredManifest.resources.database).toMatchObject({ kind: "borrowed-pglite" });
    await expect(fetch(`${await endpointOf(recovered)}/health`)).resolves.toMatchObject({
      status: 200,
    });
  }, 90_000);

  it("prepares a candidate early on the live host and adopts it only at its own activation", async () => {
    const child = await observeChildWorkCounters("server-host.early.");
    try {
      const { project, lease } = await projectFixture();
      const allocated = await ports(2);
      const service = pgliteLifecycle(
        project,
        lease,
        new MemoryProjectLifecycleStore(),
        (generation) => allocated[generation - 1]!,
        { readinessTimeoutMs: 60_000 },
      );
      const active = await service.reconcileAccepted(nativeFirst, selectorFor(nativeFirst));
      expect(active.ok, JSON.stringify(active)).toBe(true);
      if (!active.ok) return;
      const endpoint = await endpointOf(active);
      const manifest = active.active.manifest as LocalProcessResourceManifestV2;
      const write = async (id: string, title: string): Promise<number> => {
        const route = nativeArtifactOf(nativeFirst).routes.find(
          (entry) => entry.handler.kind === "module" && entry.handler.export === "persistTask",
        );
        if (route === undefined) throw new Error("native write route is missing");
        const response = await fetch(`${endpoint}/${route.path}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${manifest.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ id, title }),
        });
        await response.text();
        return response.status;
      };

      // A delivery settles its broadcast before the next save builds; the host it activated
      // still receives that save's candidate.
      service.settleBroadcast!(active.active, { broadcast: true });
      // A candidate whose delivery ends before its activation: the predecessor keeps serving.
      service.prepareEarlyCandidate(nativeSecond);
      service.discardEarlyCandidate(nativeSecond.receipt.publicationRef);
      await expect(write("00000000-0000-8000-8000-0000000000e1", "after-discard")).resolves.toBe(
        200,
      );
      // A newer candidate supersedes an older one; the activation adopts the one it names. A
      // late discard of another candidate (an earlier delivery ending) leaves it.
      service.prepareEarlyCandidate(schemaSecond);
      service.prepareEarlyCandidate(nativeSecond);
      service.discardEarlyCandidate(schemaSecond.receipt.publicationRef);
      const successor = await service.reconcileAccepted(nativeSecond, selectorFor(nativeSecond));
      expect(successor.ok, JSON.stringify(successor)).toBe(true);
      if (!successor.ok) return;
      expect((successor.active.manifest as LocalProcessResourceManifestV2).token).toBe(
        manifest.token,
      );
      await expect.poll(child.counts, { timeout: 10_000 }).toEqual({
        "server-host.early.prepared": 2,
        "server-host.early.discarded.refused": 1,
        "server-host.early.adopted": 1,
        "server-host.early.slot.prepared": 3,
        "server-host.early.slot.discarded.refused": 1,
        "server-host.early.slot.discarded.superseded": 1,
        "server-host.early.slot.adopted": 1,
      });
      await expect(service.stop()).resolves.toMatchObject({ ok: true });
      const persisted = new PGlite(join(project.karstDirectory, "runtime", "pglite"));
      try {
        await persisted.waitReady;
        await expect(
          persisted.query(`select title from public.task where id = $1`, [
            "00000000-0000-8000-8000-0000000000e1",
          ]),
        ).resolves.toMatchObject({ rows: [{ title: "after-discard" }] });
      } finally {
        await persisted.close();
      }
    } finally {
      await child.close();
    }
  }, 120_000);

  it("serializes an admitted predecessor write into a PGlite successor handoff", async () => {
    const { project, lease } = await projectFixture();
    const allocated = await ports(2);
    const service = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      (generation) => (generation === 1 ? allocated[0]! : allocated[1]!),
      { readinessTimeoutMs: 60_000 },
    );
    const active = await service.reconcileAccepted(
      heldTransactionFirst,
      selectorFor(heldTransactionFirst),
    );
    expect(active.ok, JSON.stringify(active)).toBe(true);
    if (!active.ok) return;
    const manifest = active.active.manifest as LocalProcessResourceManifestV2;
    const holdRoute = nativeArtifactOf(heldTransactionFirst).routes.find(
      (route) => route.handler.kind === "module" && route.handler.export === "holdAcrossFetch",
    );
    if (holdRoute === undefined) throw new Error("held transaction route is missing");

    // The write holds its transaction open across a fetch this test answers, so it is admitted
    // before the successor starts; the successor removes a field, which changes the shape.
    let reached!: () => void;
    const fetchReached = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const remote = createServer((_request, response) => {
      reached();
      void answered.then(() => response.end("ok"));
    });
    const [remotePort] = await ports(1);
    await listen(remote, remotePort!);
    try {
      const holding = postNative(await endpointOf(active), manifest, holdRoute.path, {
        url: `http://127.0.0.1:${remotePort}/`,
        title: "serialized-handoff",
      });
      // A refused call would never reach the fetch.
      await Promise.race([
        fetchReached,
        holding.then((refused) => {
          throw new Error(JSON.stringify(refused));
        }),
      ]);
      const succeeding = service.reconcileAccepted(
        heldTransactionNoteRemoved,
        selectorFor(heldTransactionNoteRemoved),
      );
      const waited = await Promise.race([
        succeeding.then(() => "settled"),
        new Promise((resolve) => setTimeout(() => resolve("waiting"), 500)),
      ]);
      expect(waited, "the successor did not wait for the admitted write").toBe("waiting");
      answer();
      const held = await holding;
      expect(held.status, JSON.stringify(held)).toBe(200);
      expect(held.body).toEqual({ ok: true, value: 1 });
      const successor = await succeeding;
      expect(successor.ok, JSON.stringify(successor)).toBe(true);
      if (!successor.ok) return;
      // A live successor borrows the predecessor's exact worker binding.
      const successorManifest = successor.active.manifest as LocalProcessResourceManifestV2;
      expect(successorManifest.resources.database).toEqual(manifest.resources.database);
      // The live host receives its successor on the channel, without a payload file.
      expect(successorManifest.token).toBe(manifest.token);
      expect(successorManifest.predecessor?.publication.acceptedVersionId).toBe(
        heldTransactionFirst.receipt.versionId,
      );
      await expect(
        readFile(join(project.root, successorManifest.payloadPath)),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      answer();
      await close(remote);
    }
    await expect(service.stop()).resolves.toMatchObject({ ok: true });

    const persisted = new PGlite(join(project.karstDirectory, "runtime", "pglite"));
    try {
      await persisted.waitReady;
      await expect(persisted.query(`select title from public.holds`)).resolves.toMatchObject({
        rows: [{ title: "serialized-handoff" }],
      });
    } finally {
      await persisted.close();
    }
  }, 90_000);

  it("a live successor sent before its history COMMIT publishes, commits its shape and writes its row only after `durable`; `abandon` leaves the prior revision", async () => {
    const { project, lease } = await projectFixture();
    const allocated = await ports(2);
    const service = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      (generation) => (generation === 1 ? allocated[0]! : allocated[1]!),
      { readinessTimeoutMs: 60_000 },
    );
    const active = await service.reconcileAccepted(
      heldTransactionFirst,
      selectorFor(heldTransactionFirst),
    );
    expect(active.ok, JSON.stringify(active)).toBe(true);
    if (!active.ok) return;
    const manifest = active.active.manifest as LocalProcessResourceManifestV2;
    const serving = async () =>
      (
        (await fetch(`${await endpointOf(active)}/health`, {
          headers: { authorization: `Bearer ${manifest.token}` },
        }).then((response) => response.json())) as { serving: string }
      ).serving;
    /** A history write the test settles; `started` counts the lifecycle's `start` calls. */
    const gate = () => {
      let settle!: (landed: boolean) => void;
      const durable = new Promise<boolean>((resolve) => {
        settle = resolve;
      });
      const value = {
        started: 0,
        settle,
        gate: Object.freeze({ start: () => void (value.started += 1), durable }),
      };
      return value;
    };
    // The successor removes a field: its activation changes the shape.
    const successorOf = (write: ReturnType<typeof gate>) =>
      service.reconcileAccepted(
        heldTransactionNoteRemoved,
        selectorFor(heldTransactionNoteRemoved),
        undefined,
        false,
        undefined,
        write.gate,
      );
    // Abandoned: the host prepared it (its shape transaction open), then rolls it back.
    const abandoned = gate();
    const refusing = successorOf(abandoned);
    await waitUntilAsync(async () => abandoned.started === 1, 30_000);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await serving()).toBe(heldTransactionFirst.receipt.versionId);
    abandoned.settle(false);
    const refused = await refusing;
    expect(refused.ok).toBe(false);
    expect(await serving()).toBe(heldTransactionFirst.receipt.versionId);
    await expect(service.committedActivation!()).resolves.toMatchObject({
      acceptedSelector: selectorFor(heldTransactionFirst),
    });
    // Durable: nothing is served and no reply comes until the line arrives.
    const landed = gate();
    const succeeding = successorOf(landed);
    let settled = false;
    void succeeding.then(() => {
      settled = true;
    });
    await waitUntilAsync(async () => landed.started === 1, 30_000);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(settled).toBe(false);
    expect(await serving()).toBe(heldTransactionFirst.receipt.versionId);
    landed.settle(true);
    const successor = await succeeding;
    expect(successor.ok, JSON.stringify(successor)).toBe(true);
    expect(await serving()).toBe(heldTransactionNoteRemoved.receipt.versionId);
    await expect(service.committedActivation!()).resolves.toMatchObject({
      acceptedSelector: selectorFor(heldTransactionNoteRemoved),
    });
    // A launch waits for the write before it writes anything: an abandoned one launches nothing.
    await expect(service.stop()).resolves.toMatchObject({ ok: true });
    const launchAbandoned = gate();
    launchAbandoned.settle(false);
    const launch = await service.reconcileAccepted(
      heldTransactionFirst,
      selectorFor(heldTransactionFirst),
      undefined,
      false,
      undefined,
      launchAbandoned.gate,
    );
    expect(launch.ok).toBe(false);
    expect(launchAbandoned.started).toBe(1);
    await expect(service.committedActivation!()).resolves.toMatchObject({
      acceptedSelector: selectorFor(heldTransactionNoteRemoved),
    });
    await expect(service.stop()).resolves.toMatchObject({ ok: true });
  }, 90_000);

  it("fails stopped inspection closed for an unmanifested PGlite path", async () => {
    const { project } = await projectFixture();
    const pgliteDir = join(project.karstDirectory, "runtime", "pglite");
    await mkdir(pgliteDir, { recursive: true });
    await writeFile(join(pgliteDir, "foreign"), "not-owned");
    await expect(inspectStoppedProject(project)).resolves.toMatchObject({
      data: { database: { kind: "pglite", state: "configured-not-started" } },
      application: { kind: "unavailable", reason: "authority-failed" },
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: "KST_PROMOTION_STATE_FAILED" }),
      ]),
    });
  });

  it("preserves PGlite ownership through live and stopped inspection", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const state = new FsProjectLifecycleStore(
      join(project.karstDirectory, "state", "lifecycle", "local-process.json"),
    );
    const service = pgliteLifecycle(project, lease, state, () => port!, {
      readinessTimeoutMs: 60_000,
    });
    const launched = await service.reconcileAccepted(schemaFirst, selectorFor(schemaFirst));
    expect(launched.ok, JSON.stringify(launched)).toBe(true);
    if (!launched.ok) return;
    const manifest = launched.active.manifest as LocalProcessResourceManifestV2;
    const pgliteDir = join(project.karstDirectory, "runtime", "pglite");
    const retainedPglite = join(project.karstDirectory, "runtime", "pglite-live-retained");

    await rename(pgliteDir, retainedPglite);
    await symlink(retainedPglite, pgliteDir, "dir");
    await expect(service.inspect()).resolves.toMatchObject({
      ok: false,
      reason: "runtime-unproved",
    });
    await rm(pgliteDir);
    await rename(retainedPglite, pgliteDir);
    await expect(service.inspect()).resolves.toMatchObject({ ok: true, status: "active" });

    await rename(pgliteDir, retainedPglite);
    await expect(service.inspect()).resolves.toMatchObject({
      ok: false,
      reason: "runtime-unproved",
    });
    await rename(retainedPglite, pgliteDir);
    await expect(service.inspect()).resolves.toMatchObject({ ok: true, status: "active" });

    const retainedProcess = `${join(project.root, manifest.pidPath)}.retained`;
    const processRecord = JSON.parse(
      await readFile(join(project.root, manifest.pidPath), "utf8"),
    ) as {
      readonly revision: 1;
      readonly token: string;
      readonly processId: number;
    };
    await rename(join(project.root, manifest.pidPath), retainedProcess);
    await writeFile(
      join(project.root, manifest.pidPath),
      `${JSON.stringify({
        ...processRecord,
        processId: processRecord.processId + 1,
      })}\n`,
    );
    try {
      // Live status uses its admitted image. Cold inspection still proves the launch records.
      await expect(service.inspect()).resolves.toMatchObject({ ok: true, status: "active" });
      await expect(
        proveManifestBoundProcessState(manifest, {
          projectRoot: project.root,
          requireProcessRecord: true,
        }),
      ).rejects.toThrow("process record differs from durable launch ownership");
    } finally {
      await rm(join(project.root, manifest.pidPath));
      await rename(retainedProcess, join(project.root, manifest.pidPath));
    }
    await expect(service.inspect()).resolves.toMatchObject({ ok: true, status: "active" });

    const retainedOwner = `${join(project.root, manifest.launchOwnerPath)}.retained`;
    const ownerRecord = JSON.parse(
      await readFile(join(project.root, manifest.launchOwnerPath), "utf8"),
    ) as Record<string, unknown>;
    await rename(join(project.root, manifest.launchOwnerPath), retainedOwner);
    await writeFile(
      join(project.root, manifest.launchOwnerPath),
      `${JSON.stringify({
        ...ownerRecord,
        startTime: String(BigInt(String(ownerRecord["startTime"])) + 1n),
      })}\n`,
    );
    try {
      await expect(service.inspect()).resolves.toMatchObject({ ok: true, status: "active" });
      await expect(
        proveManifestBoundProcessState(manifest, {
          projectRoot: project.root,
          requireProcessRecord: true,
        }),
      ).rejects.toThrow("live process identity differs from durable launch ownership");
    } finally {
      await rm(join(project.root, manifest.launchOwnerPath));
      await rename(retainedOwner, join(project.root, manifest.launchOwnerPath));
    }
    await expect(service.inspect()).resolves.toMatchObject({ ok: true, status: "active" });

    const activeRecord = await state.read();
    if (activeRecord?.phase.kind !== "active")
      throw new Error("active lifecycle fixture is missing");
    const launchOwner = await readFile(join(project.root, manifest.launchOwnerPath), "utf8");
    const interrupted: ProjectLifecycleRecordV2 = Object.freeze({
      ...activeRecord,
      generation: activeRecord.generation + 1,
      phase: Object.freeze({
        kind: "stopped" as const,
        lastAccepted: activeRecord.phase.active.publication,
        retainedManifests: Object.freeze([manifest]),
      }),
    });
    await expect(state.write(interrupted, activeRecord.generation)).resolves.toBe("written");

    await expect(inspectStoppedProject(project)).resolves.toMatchObject({
      application: { kind: "unavailable", reason: "authority-failed" },
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: "KST_PROMOTION_STATE_FAILED" }),
      ]),
    });
    const stoppedRecord = await state.read();
    if (stoppedRecord === null) throw new Error("stopped lifecycle fixture is missing");
    await expect(
      state.write(
        Object.freeze({
          ...activeRecord,
          generation: stoppedRecord.generation + 1,
        }),
        stoppedRecord.generation,
      ),
    ).resolves.toBe("written");
    await expect(service.stop()).resolves.toMatchObject({ ok: true });
    await expect(inspectStoppedProject(project)).resolves.toMatchObject({
      data: { database: { kind: "pglite", state: "stopped" } },
      application: { kind: "inactive", lifecycleState: "service-stopped" },
    });

    await mkdir(join(project.root, manifest.candidateDirectory));
    await mkdir(dirname(join(project.root, manifest.launchOwnerPath)));
    await writeFile(join(project.root, manifest.launchOwnerPath), launchOwner);
    await expect(inspectStoppedProject(project)).resolves.toMatchObject({
      application: { kind: "unavailable", reason: "authority-failed" },
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: "KST_PROMOTION_STATE_FAILED" }),
      ]),
    });

    const owner = JSON.parse(
      await readFile(join(project.root, manifest.launchOwnerPath), "utf8"),
    ) as Record<string, unknown>;
    await writeFile(
      join(project.root, manifest.launchOwnerPath),
      `${JSON.stringify({
        ...owner,
        token: `${String(owner["token"])}-substituted`,
      })}\n`,
    );
    await expect(inspectStoppedProject(project)).resolves.toMatchObject({
      application: { kind: "unavailable", reason: "authority-failed" },
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: "KST_PROMOTION_STATE_FAILED" }),
      ]),
    });
    await rm(join(project.root, manifest.candidateDirectory), { recursive: true });
    await rm(dirname(join(project.root, manifest.launchOwnerPath)), { recursive: true });
    await expect(inspectStoppedProject(project)).resolves.toMatchObject({
      data: { database: { kind: "pglite", state: "stopped" } },
      application: { kind: "inactive", lifecycleState: "service-stopped" },
    });

    const retained = join(project.karstDirectory, "runtime", "pglite-retained");
    await rename(pgliteDir, retained);
    await mkdir(pgliteDir);
    await writeFile(join(pgliteDir, "sentinel"), "foreign");
    await expect(inspectStoppedProject(project)).resolves.toMatchObject({
      application: { kind: "unavailable", reason: "authority-failed" },
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_PROMOTION_STATE_FAILED",
          fault: "system",
        }),
      ]),
    });
  }, 90_000);

  it("failed PGlite successor closes its borrower, retains prior data, reports its committed shape, and succeeds on exact retry", async () => {
    const { project, lease } = await projectFixture();
    const [activePort, failedPort] = await ports(2);
    const state = new MemoryProjectLifecycleStore();
    const pgliteDir = join(project.karstDirectory, "runtime", "pglite");
    const occupant = createServer((_request, response) => response.end("collision"));
    let collisionInjected = false;
    const service = pgliteLifecycle(
      project,
      lease,
      state,
      (generation) => (generation === 1 ? activePort! : failedPort!),
      {
        processDependencies: {
          launch: async (input) => {
            if (input.versionId === nativeSecond.receipt.versionId && !collisionInjected) {
              collisionInjected = true;
              // The adapter's no-mutation port preflight has completed. Bind
              // now so the real child attempts shape activation and then
              // fails at listen after opening its borrowed database. Candidate
              // cleanup must close only that borrower and retain the worker.
              // Keep the collision through the bounded automatic retries so
              // this reconcile returns the failure before the explicit retry.
              await listen(occupant, failedPort!);
              return realHostProcess(input);
            }
            return input.versionId === nativeFirst.receipt.versionId
              ? isolatedRealHostProcess(input)
              : realHostProcess(input);
          },
        },
      },
    );
    const active = await service.reconcileAccepted(nativeFirst, selectorFor(nativeFirst));
    expect(active.ok, JSON.stringify(active)).toBe(true);
    if (!active.ok) return;
    const endpoint = await endpointOf(active);
    const activeManifest = active.active.manifest as LocalProcessResourceManifestV2;
    const artifact = nativeArtifactOf(nativeFirst);
    const native = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations!);
    const queryReference = native.serverReferences.find(
      (reference) => reference.transport === "query",
    );
    const writeRoute = artifact.routes.find(
      (route) => route.handler.kind === "module" && route.handler.export === "persistTask",
    );
    if (queryReference === undefined || writeRoute === undefined) {
      throw new Error("prior native query/write correspondence is incomplete");
    }
    const taskId = "00000000-0000-8000-8000-000000000002";
    const write = await fetch(`${endpoint}/${writeRoute.path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${activeManifest.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id: taskId, title: "prior-survives" }),
    });
    expect(write.status, await write.text()).toBe(200);
    await expect(
      queryNative(endpoint, queryReference.serverReferenceId, ["prior-browser"]),
    ).resolves.toMatchObject({ body: [{ id: taskId, title: "prior-survives" }] });
    await expect(
      fetch(`${endpoint}/health`, {
        headers: { authorization: `Bearer ${activeManifest.token}` },
      }).then((response) => response.json()),
    ).resolves.toEqual({
      ok: true,
      tenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      serving: nativeFirst.receipt.versionId,
    });
    await expect(service.inspect()).resolves.toMatchObject({ ok: true, status: "active" });
    expect(await state.read()).toMatchObject({ phase: { kind: "active" } });
    try {
      const failed = await service.reconcileAccepted(nativeSecond, selectorFor(nativeSecond));
      // The successor activated its shape (task gained priority) before listen failed: the prior
      // keeps serving, and the failure names the retry its writes wait for.
      expect(failed, JSON.stringify(failed)).toMatchObject({
        ok: false,
        reason: "candidate-failed-after-shape-activation",
        priorActiveRetained: true,
        repair: {
          id: "retry-candidate-start",
          params: {
            reason: "candidate-failed-after-shape-activation",
            acceptedVersionId: nativeSecond.receipt.versionId,
          },
        },
      });
      expect(collisionInjected).toBe(true);
      await expect(
        fetch(`${endpoint}/health`, {
          headers: { authorization: `Bearer ${activeManifest.token}` },
        }).then((response) => response.json()),
      ).resolves.toMatchObject({ serving: nativeFirst.receipt.versionId });
      await expect(
        queryNative(endpoint, queryReference.serverReferenceId, ["prior-browser"]),
      ).resolves.toMatchObject({ body: [{ id: taskId, title: "prior-survives" }] });
      const secondId = "00000000-0000-8000-8000-000000000003";
      const afterRollbackWrite = await fetch(`${endpoint}/${writeRoute.path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${activeManifest.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ id: secondId, title: "prior-write-refused" }),
      });
      expect(afterRollbackWrite.status).toBe(500);
      await expect(afterRollbackWrite.json()).resolves.toMatchObject({
        ok: false,
        code: "KST_SHAPE_CHANGED_DURING_WRITE",
      });
      await expect(
        queryNative(endpoint, queryReference.serverReferenceId, ["prior-browser"]),
      ).resolves.toMatchObject({ body: [{ id: taskId, title: "prior-survives" }] });
      expect(await state.read()).toMatchObject({
        phase: {
          kind: "active",
          active: {
            publication: { acceptedVersionId: nativeFirst.receipt.versionId },
            manifest: { acceptedVersionId: nativeFirst.receipt.versionId },
          },
        },
      });
      expect((await readdir(pgliteDir)).length).toBeGreaterThan(0);
      await close(occupant);
      const retried = await service.reconcileAccepted(nativeSecond, selectorFor(nativeSecond));
      expect(retried.ok, JSON.stringify(retried)).toBe(true);
      if (!retried.ok) return;
      // The repair worked: the successor writes.
      const successorWrite = nativeArtifactOf(nativeSecond).routes.find(
        (route) => route.handler.kind === "module" && route.handler.export === "persistTask",
      );
      if (successorWrite === undefined) throw new Error("successor native write route is missing");
      const resumed = await fetch(`${await endpointOf(retried)}/${successorWrite.path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${(retried.active.manifest as LocalProcessResourceManifestV2).token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ id: secondId, title: "writes-after-retry" }),
      });
      expect(resumed.status, await resumed.text()).toBe(200);
      await expect(service.stop()).resolves.toMatchObject({ ok: true });
      const persisted = new PGlite(pgliteDir);
      try {
        await persisted.waitReady;
        await expect(
          persisted.query(
            `select id, title from public.task where id = $1 or id = $2 order by id`,
            [taskId, secondId],
          ),
        ).resolves.toMatchObject({
          rows: [
            { id: taskId, title: "prior-survives" },
            { id: secondId, title: "writes-after-retry" },
          ],
        });
      } finally {
        await persisted.close();
      }
    } finally {
      if (occupant.listening) await close(occupant);
    }
  }, 90_000);

  it("keeps the local-process import closure free of container and database adapters", async () => {
    const root = join(import.meta.dirname, "..", "src");
    const pending = [join(root, "local-process-lifecycle.ts")];
    const visited = new Set<string>();
    const forbidden = /(?:tenant-group-compose|docker-resource|postgres|local-launcher)/u;
    while (pending.length > 0) {
      const path = pending.pop()!;
      if (visited.has(path)) continue;
      visited.add(path);
      const source = await readFile(path, "utf8");
      // Line-anchored, so a `from "./x"` inside a doc comment is not read as an import.
      const imports = [
        ...source.matchAll(/^(?:(?:import|export)\b|\})[^\n]*?\sfrom\s+["']([^"']+)["']/gmu),
      ].map((match) => match[1]!);
      expect(imports.filter((specifier) => forbidden.test(specifier))).toEqual([]);
      for (const specifier of imports) {
        if (!specifier.startsWith(".")) continue;
        const imported = join(dirname(path), specifier);
        const resolved = specifier.endsWith(".js")
          ? existsSync(imported)
            ? imported
            : imported.replace(/\.js$/u, ".ts")
          : `${imported}.ts`;
        if (resolved.startsWith(root)) pending.push(resolved);
      }
    }
    expect(await readFile(join(root, "index.ts"), "utf8")).not.toContain("local-process-lifecycle");
    expect(await readFile(join(root, "node-project-service.ts"), "utf8")).not.toContain(
      "local-process-lifecycle",
    );
    const handoff = await readFile(join(root, "production-host-activation.ts"), "utf8");
    expect(handoff).not.toMatch(
      /database-port|createPgDatabasePort|createPGliteDatabasePort|pglite|process\.env/u,
    );
    expect(visited.has(join(root, "production-host-activation.ts"))).toBe(true);
    // The standalone host entry loads no PGlite either.
    expect(
      await readFile(join(root, "..", "..", "app-host", "src", "main.ts"), "utf8"),
    ).not.toMatch(/@electric-sql\/pglite/u);
  });
});

/** Runs `run` with this process's `project-service.database-attach.*` counts. */
async function withAttachCounts(
  run: (work: Readonly<Record<string, number>>) => Promise<void>,
): Promise<void> {
  const work: Record<string, number> = {};
  const holder = globalThis as { __karstWorkSinkV1?: unknown };
  const previousSink = holder.__karstWorkSinkV1;
  holder.__karstWorkSinkV1 = {
    count(name: string, amount: number) {
      if (name.startsWith("project-service.database-attach"))
        work[name] = (work[name] ?? 0) + amount;
    },
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    await run(work);
  } finally {
    if (previousSink === undefined) delete holder.__karstWorkSinkV1;
    else holder.__karstWorkSinkV1 = previousSink;
  }
}
