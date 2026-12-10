import { mkdtemp, readdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { acquireProjectMutationLease, type ProjectMutationLease } from "../src/mutation-lease.js";
import { PGLITE_TEMPLATE_RESTORE_MARKER } from "../src/pglite-data-template.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import {
  createProjectPgliteLifecycle,
  MemoryPgliteInfrastructureStore,
  PgliteInfrastructure,
  inspectPgliteInfrastructureReadOnly,
  workerProcessRunning,
  type PgliteInfrastructureStateV1,
} from "../src/pglite-infrastructure.js";
import type { PGliteWorkerLaunchOwnerV1 } from "../src/pglite-worker.js";
import { validateProjectRoot, type ValidatedProjectRoot } from "../src/project-root.js";

const roots: string[] = [];
const leases: ProjectMutationLease[] = [];
const workerEntryPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../.karst/test-fixtures/project-service-runtime/dist/pglite-worker.js",
);

// One per-file template directory: the first real worker creates the template, later ones restore it.
let dataTemplateDirectory: string;
beforeAll(async () => {
  dataTemplateDirectory = await mkdtemp(join(tmpdir(), "karst-pglite-templates-"));
});
afterAll(async () => {
  await rm(dataTemplateDirectory, { recursive: true, force: true });
});

afterEach(async () => {
  for (const lease of leases.splice(0)) await lease.close().catch(() => undefined);
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function projectFixture(): Promise<{
  readonly project: ValidatedProjectRoot;
  readonly lease: ProjectMutationLease;
}> {
  const root = await mkdtemp(join(tmpdir(), "karst-pglite-infrastructure-"));
  roots.push(root);
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
    })}\n`,
  );
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  const lease = await acquireProjectMutationLease(project);
  leases.push(lease);
  return { project, lease };
}

async function state(project: ValidatedProjectRoot): Promise<PgliteInfrastructureStateV1> {
  const envelope = JSON.parse(
    await readFile(
      join(project.karstDirectory, "state/lifecycle/pglite-infrastructure.json"),
      "utf8",
    ),
  ) as { readonly payload: PgliteInfrastructureStateV1 };
  return envelope.payload;
}

describe("project-scoped PGlite infrastructure", () => {
  it("starts the journal worker for a server operation without a schema", async () => {
    let ensures = 0;
    const service = createProjectPgliteLifecycle({
      project: Object.freeze({ root: "/project", karstDirectory: "/project/.karst" }),
      lease: Object.freeze({}),
      portForGeneration: () => 30_000,
      infrastructure: Object.freeze({
        inspect: async () => Object.freeze({ status: "absent" as const }),
        ensure: async () => {
          ensures += 1;
          return Object.freeze({});
        },
      }),
      processLifecycle: Object.freeze({
        reconcileAccepted: async () =>
          Object.freeze({
            ok: true as const,
            kind: "activated" as const,
            generation: 1,
            active: Object.freeze({ publication: Object.freeze({ publicationRef: "server" }) }),
            retirementPending: false,
          }),
      }),
      store: new MemoryPgliteInfrastructureStore(),
    } as never);

    await expect(
      service.reconcileAccepted(
        Object.freeze({ receipt: { sourceOnly: { server: true, schema: false } } }) as never,
        Object.freeze({}) as never,
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(ensures).toBe(1);
  });

  it("joins an owned transition before reading exact settled lifecycle truth", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const active = Object.freeze({ publication: Object.freeze({ publicationRef: "settled" }) });
    const prior = Object.freeze({ publication: Object.freeze({ publicationRef: "prior" }) });
    const processLifecycle = {
      inspect: async () =>
        Object.freeze({ ok: true as const, status: "active" as const, generation: 1, active }),
      inspectSnapshot: async () =>
        Object.freeze({
          ok: true as const,
          status: "active" as const,
          generation: 0,
          active: prior,
        }),
      observeActive: async () => "ready" as const,
      reconcileAccepted: async () => {
        entered();
        await held;
        return Object.freeze({
          ok: true as const,
          kind: "activated" as const,
          generation: 1,
          active,
          retirementPending: false,
        });
      },
    };
    const service = createProjectPgliteLifecycle({
      project: Object.freeze({ root: "/project", karstDirectory: "/project/.karst" }),
      lease: Object.freeze({}),
      portForGeneration: () => 30_000,
      infrastructure: Object.freeze({
        inspect: async () => Object.freeze({ status: "absent" as const }),
        ensure: async () => Object.freeze({}),
      }),
      processLifecycle,
      store: new MemoryPgliteInfrastructureStore(),
    } as never);

    const transition = service.reconcileAccepted(
      Object.freeze({ sourceOnly: { schema: false } }) as never,
      Object.freeze({}) as never,
    );
    await started;
    const settled = service.inspectSettled();
    await expect(service.inspectSnapshot()).resolves.toMatchObject({
      ok: true,
      status: "active",
      active: { publication: { publicationRef: "prior" } },
    });
    await expect(service.inspect()).resolves.toMatchObject({
      ok: false,
      reason: "runtime-unproved",
    });
    release();
    await expect(transition).resolves.toMatchObject({ ok: true });
    await expect(settled).resolves.toMatchObject({
      ok: true,
      status: "active",
      active: { publication: { publicationRef: "settled" } },
    });
  });

  it("keeps a client-only application active while its unused database worker is stopped", async () => {
    const active = Object.freeze({
      publication: Object.freeze({ publicationRef: "client-only" }),
      manifest: Object.freeze({
        resources: Object.freeze({ database: Object.freeze({ kind: "absent" as const }) }),
      }),
    });
    let application: Readonly<
      | { readonly ok: true; readonly status: "stopped"; readonly generation: number }
      | {
          readonly ok: true;
          readonly status: "active";
          readonly generation: number;
          readonly active: typeof active;
        }
    > = Object.freeze({
      ok: true as const,
      status: "stopped" as const,
      generation: 1,
    });
    let stops = 0;
    const processLifecycle = {
      inspect: async () => application,
      borrowsPglite: () => false,
      stop: async () => {
        stops += 1;
        application = Object.freeze({
          ok: true as const,
          status: "stopped" as const,
          generation: 3,
        });
        return Object.freeze({ ok: true as const, kind: "stopped" as const, generation: 3 });
      },
      reconcileAccepted: async () => {
        application = Object.freeze({
          ok: true as const,
          status: "active" as const,
          generation: 2,
          active,
        });
        return Object.freeze({
          ok: true as const,
          kind: "activated" as const,
          generation: 2,
          active,
          retirementPending: false,
        });
      },
    };
    const service = createProjectPgliteLifecycle({
      project: Object.freeze({ root: "/project", karstDirectory: "/project/.karst" }),
      lease: Object.freeze({}),
      portForGeneration: () => 30_000,
      infrastructure: Object.freeze({
        inspect: async () => Object.freeze({ status: "stopped" as const }),
        ensure: async () => Object.freeze({}),
      }),
      processLifecycle,
      store: new MemoryPgliteInfrastructureStore(),
    } as never);

    await expect(
      service.reconcileAccepted(
        Object.freeze({ sourceOnly: { server: false, schema: false } }) as never,
        Object.freeze({}) as never,
      ),
    ).resolves.toMatchObject({ ok: true, generation: 2 });
    await expect(service.inspectSettled()).resolves.toMatchObject({
      ok: true,
      status: "active",
      generation: 2,
      active: { publication: { publicationRef: "client-only" } },
    });
    expect(stops).toBe(0);
  });

  it("releases a rejected transition tail before admitting its successor", async () => {
    let reconciliations = 0;
    const processLifecycle = {
      inspect: async () =>
        Object.freeze({ ok: true as const, status: "absent" as const, generation: 0 }),
      reconcileAccepted: async () => {
        reconciliations += 1;
        if (reconciliations === 1) throw new Error("injected transition rejection");
        return Object.freeze({
          ok: true as const,
          kind: "activated" as const,
          generation: 1,
          active: Object.freeze({ publication: Object.freeze({ publicationRef: "successor" }) }),
          retirementPending: false,
        });
      },
    };
    const service = createProjectPgliteLifecycle({
      project: Object.freeze({ root: "/project", karstDirectory: "/project/.karst" }),
      lease: Object.freeze({}),
      portForGeneration: () => 30_000,
      infrastructure: Object.freeze({
        inspect: async () => Object.freeze({ status: "absent" as const }),
        ensure: async () => Object.freeze({}),
      }),
      processLifecycle,
      store: new MemoryPgliteInfrastructureStore(),
    } as never);

    await expect(
      service.reconcileAccepted(
        Object.freeze({ sourceOnly: { schema: false } }) as never,
        Object.freeze({}) as never,
      ),
    ).rejects.toThrow("injected transition rejection");
    await expect(
      service.reconcileAccepted(
        Object.freeze({ sourceOnly: { schema: false } }) as never,
        Object.freeze({}) as never,
      ),
    ).resolves.toMatchObject({
      ok: true,
      active: { publication: { publicationRef: "successor" } },
    });
    expect(reconciliations).toBe(2);
  });

  it("does not advertise stale application or worker evidence before queued recovery", async () => {
    let releaseRecovery!: () => void;
    const recoveryHeld = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    let recoveryStarted!: () => void;
    const startedRecovery = new Promise<void>((resolve) => {
      recoveryStarted = resolve;
    });
    let releaseReconcile!: () => void;
    const reconcileHeld = new Promise<void>((resolve) => {
      releaseReconcile = resolve;
    });
    let reconcileStarted!: () => void;
    const startedReconcile = new Promise<void>((resolve) => {
      reconcileStarted = resolve;
    });
    const processLifecycle = {
      inspect: async () =>
        Object.freeze({
          ok: true as const,
          status: "active" as const,
          generation: 1,
          active: Object.freeze({
            manifest: Object.freeze({
              resources: Object.freeze({
                database: Object.freeze({ kind: "borrowed-pglite" as const }),
              }),
            }),
          }),
        }),
      borrowsPglite: () => true,
      observeActive: async () => "ready" as const,
      stop: async () =>
        Object.freeze({ ok: true as const, kind: "stopped" as const, generation: 2 }),
      reconcileAccepted: async (
        _receipt: unknown,
        _selector: unknown,
        transitionObserver?: Readonly<{
          clear(): void;
          publish(
            inspection: Readonly<{ ok: true; status: "active"; generation: number }>,
          ): void | Promise<void>;
        }>,
      ) => {
        transitionObserver?.clear();
        await transitionObserver?.publish(
          Object.freeze({
            ok: true as const,
            status: "active" as const,
            generation: 3,
          }),
        );
        reconcileStarted();
        await reconcileHeld;
        return Object.freeze({
          ok: false as const,
          reason: "candidate-failed" as const,
          detail: "held",
        });
      },
    };
    const service = createProjectPgliteLifecycle({
      project: Object.freeze({ root: "/project", karstDirectory: "/project/.karst" }),
      lease: Object.freeze({}),
      portForGeneration: () => 30_000,
      infrastructure: Object.freeze({
        inspect: async () => {
          recoveryStarted();
          await recoveryHeld;
          return Object.freeze({ status: "unavailable" as const });
        },
        stop: async () => undefined,
        ensure: async () => Object.freeze({}),
      }),
      processLifecycle,
      store: new MemoryPgliteInfrastructureStore(),
    } as never);

    const reconcile = service.reconcileAccepted(
      Object.freeze({ sourceOnly: { schema: true } }) as never,
      Object.freeze({}) as never,
    );
    await startedRecovery;
    const [application, database] = await Promise.all([
      service.inspect(),
      service.inspectDatabaseState(),
    ]);
    releaseRecovery();
    await startedReconcile;
    releaseReconcile();
    await reconcile;

    expect(application).toMatchObject({ ok: false, reason: "runtime-unproved" });
    expect(database).toBe("preparing");
    await new Promise<void>((resolve) => setImmediate(resolve));
    await expect(service.inspectDatabaseState()).resolves.toBe("stopped");
  });

  it("fails closed when the marked predecessor dies before activating is published", async () => {
    let releasePreparation!: () => void;
    const preparationHeld = new Promise<void>((resolve) => {
      releasePreparation = resolve;
    });
    let preparationStarted!: () => void;
    const startedPreparation = new Promise<void>((resolve) => {
      preparationStarted = resolve;
    });
    let releaseActivation!: () => void;
    const activationHeld = new Promise<void>((resolve) => {
      releaseActivation = resolve;
    });
    let activationStarted!: () => void;
    const startedActivation = new Promise<void>((resolve) => {
      activationStarted = resolve;
    });
    let priorReady = true;
    const prior = Object.freeze({ publicationRef: "prior-publication" });
    const processLifecycle = {
      inspect: async () =>
        Object.freeze({ ok: true as const, status: "active" as const, generation: 1 }),
      observeActive: async () => (priorReady ? ("ready" as const) : ("absent" as const)),
      reconcileAccepted: async (
        _receipt: unknown,
        _selector: unknown,
        transitionObserver?: Readonly<{
          clear(): void;
          publish(
            inspection: Readonly<{
              ok: true;
              status: "active";
              generation: number;
              active: Readonly<{ publication: Readonly<{ publicationRef: string }> }>;
            }>,
          ): void | Promise<void>;
        }>,
      ) => {
        transitionObserver?.clear();
        await transitionObserver?.publish(
          Object.freeze({
            ok: true as const,
            status: "active" as const,
            generation: 1,
            active: Object.freeze({ publication: prior }),
          }),
        );
        preparationStarted();
        await preparationHeld;
        transitionObserver?.clear();
        await transitionObserver?.publish(
          Object.freeze({
            ok: true as const,
            status: "active" as const,
            generation: 2,
            active: Object.freeze({ publication: prior }),
          }),
        );
        activationStarted();
        await activationHeld;
        return Object.freeze({
          ok: false as const,
          reason: "candidate-failed" as const,
          detail: "held",
        });
      },
    };
    const service = createProjectPgliteLifecycle({
      project: Object.freeze({ root: "/project", karstDirectory: "/project/.karst" }),
      lease: Object.freeze({}),
      portForGeneration: () => 30_000,
      infrastructure: Object.freeze({
        inspect: async () => Object.freeze({ status: "ready" as const }),
        ensure: async () => Object.freeze({}),
      }),
      processLifecycle,
      store: new MemoryPgliteInfrastructureStore(),
    } as never);

    const reconcile = service.reconcileAccepted(
      Object.freeze({ sourceOnly: { schema: true } }) as never,
      Object.freeze({}) as never,
    );
    await startedPreparation;
    priorReady = false;
    releasePreparation();
    await startedActivation;

    await expect(service.inspect()).resolves.toMatchObject({
      ok: false,
      reason: "runtime-unproved",
    });
    await expect(service.inspectDatabaseState()).resolves.toBe("preparing");

    releaseActivation();
    await reconcile;
  });

  it("revalidates the candidate without probing an unresponsive database during predecessor stop", async () => {
    let releaseReconcile!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseReconcile = resolve;
    });
    let reconcileStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      reconcileStarted = resolve;
    });
    let releaseObservation!: () => void;
    const observationHeld = new Promise<void>((resolve) => {
      releaseObservation = resolve;
    });
    let observationStarted!: () => void;
    const startedObservation = new Promise<void>((resolve) => {
      observationStarted = resolve;
    });
    let holdObservation = false;
    let recoveringInspections = 0;
    let publishedSnapshots = 0;
    let workerInspections = 0;
    const processLifecycle = {
      inspect: async () => {
        recoveringInspections += 1;
        await held;
        return Object.freeze({ ok: true as const, status: "active" as const, generation: 1 });
      },
      observeActive: async () => {
        if (holdObservation) {
          observationStarted();
          await observationHeld;
        }
        return "ready" as const;
      },
      reconcileAccepted: async (
        _receipt: unknown,
        _selector: unknown,
        transitionObserver?: Readonly<{
          clear(): void;
          publish(
            inspection: Readonly<{
              ok: true;
              status: "active";
              generation: number;
              active: Readonly<{ publication: Readonly<{ publicationRef: string }> }>;
            }>,
          ): void | Promise<void>;
        }>,
      ) => {
        publishedSnapshots += 1;
        transitionObserver?.clear();
        await transitionObserver?.publish(
          Object.freeze({
            ok: true as const,
            status: "active" as const,
            generation: 1,
            active: Object.freeze({
              publication: Object.freeze({ publicationRef: "prior-publication" }),
            }),
          }),
        );
        transitionObserver?.clear();
        await transitionObserver?.publish(
          Object.freeze({
            ok: true as const,
            status: "active" as const,
            generation: 2,
            active: Object.freeze({
              publication: Object.freeze({ publicationRef: "candidate-publication" }),
            }),
          }),
        );
        reconcileStarted();
        await held;
        return Object.freeze({
          ok: false as const,
          reason: "candidate-failed" as const,
          detail: "held",
        });
      },
    };
    const service = createProjectPgliteLifecycle({
      project: Object.freeze({ root: "/project", karstDirectory: "/project/.karst" }),
      lease: Object.freeze({}),
      portForGeneration: () => 30_000,
      infrastructure: Object.freeze({
        inspect: async () => {
          workerInspections += 1;
          if (workerInspections > 1) await held;
          return Object.freeze({ status: "ready" as const });
        },
        ensure: async () => Object.freeze({}),
      }),
      processLifecycle,
      store: new MemoryPgliteInfrastructureStore(),
    } as never);

    const reconcile = service.reconcileAccepted(
      Object.freeze({ sourceOnly: { schema: true } }) as never,
      Object.freeze({}) as never,
    );
    await started;
    const inspection = service.inspect();
    const databaseInspection = service.inspectDatabaseState();
    await expect(inspection).resolves.toMatchObject({
      ok: true,
      status: "active",
      generation: 2,
      active: { publication: { publicationRef: "candidate-publication" } },
    });
    await expect(databaseInspection).resolves.toBe("preparing");
    holdObservation = true;
    const staleInspection = service.inspect();
    await startedObservation;
    releaseReconcile();
    await reconcile;
    releaseObservation();
    await expect(staleInspection).resolves.toMatchObject({ ok: false, reason: "runtime-unproved" });
    expect(recoveringInspections).toBe(0);
    expect(publishedSnapshots).toBe(1);
    expect(workerInspections).toBe(1);
  });

  it("restarts one persistent database under a new worker incarnation and exact-stops with a missing owner file", async () => {
    const { project, lease } = await projectFixture();
    const infrastructure = new PgliteInfrastructure({
      project,
      lease,
      workerEntryPath,
      dataTemplateDirectory,
    });
    const first = await infrastructure.ensure();
    // The fresh database came from the verified template of this exact PGlite runtime.
    const templates = (await readdir(dataTemplateDirectory)).filter(
      (name) => !name.startsWith("."),
    );
    expect(templates).toHaveLength(1);
    const dataPath = join(project.karstDirectory, "runtime", "pglite");
    const restored = await readdir(dataPath);
    expect(restored).toContain("PG_VERSION");
    expect(restored).not.toContain(PGLITE_TEMPLATE_RESTORE_MARKER);
    expect(restored).toEqual(
      expect.arrayContaining(await readdir(join(dataTemplateDirectory, templates[0]!, "data"))),
    );
    // pg_control starts with the cluster's system identifier, which initdb mints per cluster.
    const systemIdentifier = async (data: string) =>
      (await readFile(join(data, "global", "pg_control"))).subarray(0, 8).toString("hex");
    expect(await systemIdentifier(dataPath)).toBe(
      await systemIdentifier(join(dataTemplateDirectory, templates[0]!, "data")),
    );
    await infrastructure.withDatabasePort((port) =>
      port.transaction(async (session) => {
        await session.execute({
          sql: "create table public.lifecycle_value (value text not null)",
          params: [],
          result: "affected-rows",
        });
        await session.execute({
          sql: "insert into public.lifecycle_value (value) values ($1)",
          params: ["durable"],
          result: "affected-rows",
        });
      }),
    );
    await infrastructure.stop();
    await expect(infrastructure.inspect()).resolves.toMatchObject({ status: "stopped" });

    const second = await infrastructure.ensure();
    expect(second.resourceManifestDigest).toBe(first.resourceManifestDigest);
    expect(second.binding.projectInstanceId).toBe(first.binding.projectInstanceId);
    expect(second.binding.incarnation).not.toBe(first.binding.incarnation);
    await infrastructure.withDatabasePort(async (port) => {
      await expect(
        port.transaction(async (session) =>
          session.execute({
            sql: "select value from public.lifecycle_value",
            params: [],
            result: "rows",
          }),
        ),
      ).resolves.toMatchObject({ rows: [{ value: "durable" }] });
    });

    const ready = await state(project);
    if (ready.phase.kind !== "ready") throw new Error("ready infrastructure state is missing");
    await unlink(join(project.root, ready.phase.launch.launchOwnerPath));
    await infrastructure.stop();
    await expect(stat(join(project.root, ready.phase.launch.socketPath))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(inspectPgliteInfrastructureReadOnly(project)).resolves.toMatchObject({
      status: "stopped",
      projectInstanceId: second.binding.projectInstanceId,
      resourceManifestDigest: second.resourceManifestDigest,
    });
  }, 90_000);

  it("reads its durable record on every probe and decodes only changed bytes; a live worker answers its binding until it ends", async () => {
    const { project, lease } = await projectFixture();
    const infrastructure = new PgliteInfrastructure({
      project,
      lease,
      workerEntryPath,
      dataTemplateDirectory,
    });
    await infrastructure.ensure();
    // The first read after the launch's write decodes its bytes.
    await infrastructure.inspect();
    let decodes = 0;
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: () => undefined,
      span: (name: string) => {
        if (name === "project-service.atomic-decode.project-pglite-infrastructure") decodes += 1;
      },
      mark: () => undefined,
    };
    try {
      // The worker this instance launched and saw ready answers its binding until it ends.
      const live = await infrastructure.binding();
      await infrastructure.validateRetainedBinding(live);
      await expect(infrastructure.liveBinding()).resolves.toBe(live);
      await expect(infrastructure.inspect()).resolves.toMatchObject({ status: "ready" });
      expect(decodes).toBe(0);
      // Stopping replaces the record: the next read decodes the new bytes once.
      await infrastructure.stop();
      await expect(infrastructure.liveBinding()).resolves.toBeUndefined();
      await expect(infrastructure.inspect()).resolves.toMatchObject({ status: "stopped" });
      await expect(infrastructure.inspect()).resolves.toMatchObject({ status: "stopped" });
      expect(decodes).toBe(1);
    } finally {
      delete global.__karstWorkSinkV1;
      await infrastructure.stop();
    }
  }, 90_000);

  it("a worker that died before its exit reached this thread has no live binding", async () => {
    const { project, lease } = await projectFixture();
    const infrastructure = new PgliteInfrastructure({
      project,
      lease,
      workerEntryPath,
      dataTemplateDirectory,
    });
    try {
      const ready = await infrastructure.ensure();
      await expect(infrastructure.liveBinding()).resolves.toEqual(ready);
      const retained = await state(project);
      if (retained.phase.kind !== "ready") throw new Error("the worker is not ready");
      process.kill(retained.phase.owner.processId, "SIGKILL");
      // Blocking this thread lets the kill land while no exit can be delivered: the worker is a
      // zombie, or reaped with its exit still queued, when the binding is asked for.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      await expect(infrastructure.liveBinding()).resolves.toBeUndefined();
      // `binding` then reads the record and finds no live owner, as before the live binding.
      await expect(infrastructure.binding()).rejects.toThrow("no exact live worker binding");
      // `ensure` replaces it and the new worker is live.
      const replaced = await infrastructure.ensure();
      expect(replaced.binding.incarnation).not.toBe(ready.binding.incarnation);
      await expect(infrastructure.liveBinding()).resolves.toEqual(replaced);
    } finally {
      await infrastructure.stop();
    }
  }, 90_000);

  it("closes the admitted worker promptly when parent boot fails after opening its gate", async () => {
    const { project, lease } = await projectFixture();
    const started = Date.now();
    let fail = true;
    const infrastructure = new PgliteInfrastructure({
      project,
      lease,
      workerEntryPath,
      dataTemplateDirectory,
      dependencies: {
        checkpoint: async (point) => {
          if (point === "gate-open" && fail) {
            fail = false;
            throw new Error("injected post-gate boot failure");
          }
        },
      },
    });
    await expect(infrastructure.ensure()).rejects.toThrow("injected post-gate boot failure");
    expect(Date.now() - started).toBeLessThan(10_000);
    await expect(infrastructure.inspect()).resolves.toMatchObject({ status: "stopped" });
    const retained = await state(project);
    expect(retained.phase).toEqual({ kind: "stopped" });
    const data = await stat(join(project.root, retained.dataDirectory.path));
    expect({ dev: data.dev, ino: data.ino, mode: data.mode & 0o170000 }).toEqual(
      retained.dataDirectory.identity,
    );
    const retried = await infrastructure.ensure();
    expect(retried.binding.projectInstanceId).toBe(retained.projectInstanceId);
    await expect(infrastructure.inspect()).resolves.toMatchObject({
      status: "ready",
      projectInstanceId: retained.projectInstanceId,
      binding: { resourceManifestDigest: retried.resourceManifestDigest },
    });
    await infrastructure.stop();
  }, 90_000);
});

describe("workerProcessRunning on darwin", () => {
  const owner = (processId: number) => ({ processId, startTime: "1" }) as PGliteWorkerLaunchOwnerV1;

  it("asks the kernel with signal 0, spawning no ps: a live pid runs, an absent one does not", async () => {
    expect(await workerProcessRunning(owner(process.pid), "darwin")).toBe(true);
    expect(await workerProcessRunning(owner(2 ** 22 + 17), "darwin")).toBe(false);
  });
});
