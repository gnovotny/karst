// Local-process lifecycle: successor activation, channel loss, receipts, same-host epochs, fresh-lease cleanup, and production recovery.
import { chmodSync, readdirSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { Transform, Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { nodeProcessLauncher } from "@karst/os/node";
import {
  type BoundProjectPublication,
  type ProjectPublicationActivationSelector,
} from "../src/publication-store.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import {
  MemoryProjectLifecycleStore,
  launchProjectServiceHostChild,
  localProcessPublicEnvironment,
  createProjectLocalProcessLifecycle,
  PRODUCTION_HOST_PROCESS_TENANT_ID,
  reserveLoopbackPort,
  type LocalProcessLifecycleCheckpoint,
  type LaunchedLocalProcess,
  type LocalProcessResourceManifestV2,
  type ProjectLocalProcessLifecycle,
} from "../src/local-process-lifecycle.js";
import type { ProjectLifecycleRecordV2 } from "../src/project-lifecycle.js";
import { startNodeProjectService } from "../src/node-project-service.js";
import { createProjectPgliteLifecycle } from "../src/pglite-infrastructure.js";
import { inspectStoppedProject } from "../src/inspect-stopped.js";
import { projectRecoveryHeadCorresponds, restartPublication } from "../src/runtime.js";
import {
  TEST_INSTALLED_RUNTIME_AUTHORITY,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "./project-dependencies-fixture.js";
import {
  useLocalProcessSuite,
  acquireFixtureDependencies,
  bindingFor,
  bootLineIds,
  bootstrapAcceptedHistoryDelivery,
  browserSnapshot,
  browserSnapshotResponse,
  endpointOf,
  first,
  leases,
  lifecycle,
  lifecycles,
  lineIdsOf,
  outsideOf,
  nativeArtifactOf,
  pgliteLifecycle,
  ports,
  productionServices,
  projectFixture,
  realHostProcess,
  retainedClosureServerSuccessor,
  retainedCounterFirst,
  retainedCounterSuccessor,
  sameVersionSecondReceipt,
  second,
  schemaFirst,
  schemaSecond,
  selectorFor,
  serverHostChildEntryPath,
  startAfterManualCrash,
  untrack,
  storedPublicationAt,
} from "./local-process-fixture.js";

useLocalProcessSuite([
  "first",
  "second",
  "schemaFirst",
  "schemaSecond",
  "sameVersionSecondReceipt",
  "retainedCounterFirst",
  "retainedCounterSuccessor",
  "retainedClosureServerSuccessor",
]);

// Runs before the suite's cleanup, which cannot remove a project root that is still locked. A
// case that failed or timed out may still reach its checkpoint, so each fault is closed too.
const closeDisposalFaults: (() => void)[] = [];
afterEach(() => {
  for (const close of closeDisposalFaults.splice(0)) close();
});

/**
 * Makes the disposal of the version a host runs fail: its module generation cannot be removed
 * from a read-only directory. Armed, it locks the directories at the next activation's intent,
 * before the successor is loaded. `unlock` lets the service remove the host's files again.
 * Locking and unlocking are synchronous, so neither can run between two steps of the other.
 */
function disposalFault(karstDirectory: string) {
  let armed = false;
  let closed = false;
  const locked: string[] = [];
  const unlock = (): void => {
    for (const path of locked.splice(0)) chmodSync(path, 0o700);
  };
  closeDisposalFaults.push(() => {
    closed = true;
    unlock();
  });
  return {
    arm(): void {
      armed = true;
    },
    get armed(): boolean {
      return armed;
    },
    unlock,
    checkpoint: async (
      point: LocalProcessLifecycleCheckpoint,
      manifest: LocalProcessResourceManifestV2,
    ): Promise<void> => {
      if (closed || !armed || point !== "activation-intent") return;
      armed = false;
      const images = join(
        karstDirectory,
        "runtime",
        "application",
        `.host-${manifest.token}`,
        "artifacts",
        PRODUCTION_HOST_PROCESS_TENANT_ID,
      );
      for (const image of readdirSync(images)) {
        const executor = join(images, image, "module-executor");
        let generations: string[] = [];
        try {
          generations = readdirSync(executor);
        } catch {
          /* this image has no module executor */
        }
        if (generations.length === 0) continue;
        chmodSync(executor, 0o500);
        locked.push(executor);
      }
    },
  };
}

/** Calls the retained counter of the fixture's counter publication on its active host. */
async function retainedCounterCall(
  active: Awaited<ReturnType<ProjectLocalProcessLifecycle["reconcileAccepted"]>>,
): Promise<unknown> {
  if (!active.ok) throw new Error(active.detail);
  const route = nativeArtifactOf(retainedCounterFirst).routes.find(
    (candidate) => candidate.handler.kind === "module" && candidate.handler.export === "counter",
  );
  if (route === undefined) throw new Error("retained counter route is missing");
  const response = await fetch(`${await endpointOf(active)}/${route.path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${(active.active.manifest as LocalProcessResourceManifestV2).token}`,
      "content-type": "application/json",
    },
    body: "{}",
  });
  return response.json();
}

describe("project local-process lifecycle", () => {
  it("reopens the exact prior served selector while a newer accepted revision is pending", async () => {
    const priorHead = Object.freeze({
      sessionId: "history-session",
      walEpoch: "history-epoch",
      seq: 1,
      projectId: `npr2_b3:${"1".repeat(32)}`,
    }) satisfies ProjectPublicationActivationSelector["head"];
    const prior = Object.freeze({
      acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
    });
    const priorSelector = Object.freeze({ head: priorHead, ...prior });
    const current = Object.freeze({
      accepted: Object.freeze({
        acceptedRevisionId: `apr2_b3:${"3".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"4".repeat(32)}`,
      }),
      head: Object.freeze({ ...priorHead, seq: 2, projectId: `npr2_b3:${"2".repeat(32)}` }),
    });
    const loaded: unknown[] = [];
    const state = {
      kind: "ready",
      acceptedSnapshot: () => current,
      acceptedHistory: {
        loadAcceptedRevision: async (selector: unknown) => {
          loaded.push(selector);
          return Object.freeze({
            kind: "loaded" as const,
            value: Object.freeze({ ...prior, head: priorHead }),
          });
        },
      },
    };
    await expect(
      projectRecoveryHeadCorresponds(
        state as never,
        Object.freeze({
          ...priorSelector,
          head: Object.freeze({ ...priorHead, sessionId: "foreign-session" }),
        }),
      ),
    ).resolves.toBe(false);
    await expect(
      projectRecoveryHeadCorresponds(
        state as never,
        Object.freeze({
          ...priorSelector,
          head: Object.freeze({ ...priorHead, walEpoch: "foreign-epoch" }),
        }),
      ),
    ).resolves.toBe(false);
    await expect(
      projectRecoveryHeadCorresponds(
        state as never,
        Object.freeze({
          ...priorSelector,
          head: Object.freeze({ ...priorHead, seq: 3 }),
        }),
      ),
    ).resolves.toBe(false);
    expect(loaded).toEqual([]);
    await expect(projectRecoveryHeadCorresponds(state as never, priorSelector)).resolves.toBe(true);
    expect(loaded).toEqual([prior]);
    await expect(
      projectRecoveryHeadCorresponds(
        state as never,
        Object.freeze({
          ...priorSelector,
          head: Object.freeze({
            ...priorHead,
            seq: 2,
            projectId: `npr2_b3:${"2".repeat(32)}`,
          }),
        }),
      ),
    ).resolves.toBe(false);
    await expect(
      projectRecoveryHeadCorresponds(
        state as never,
        Object.freeze({ ...priorSelector, acceptedRecordId: `aprr3_b3:${"9".repeat(32)}` }),
      ),
    ).resolves.toBe(false);
    // A restart's record must belong to the opened lineage: history naming another record refuses.
    const restartState = {
      ...state,
      acceptedHistory: {
        ...state.acceptedHistory,
        newestDeliveredSelector: () =>
          Object.freeze({ ...priorSelector, acceptedRecordId: `aprr3_b3:${"9".repeat(32)}` }),
      },
    };
    await expect(
      restartPublication(restartState as never, {}, { activeRecord: null }),
    ).rejects.toMatchObject({
      code: "KST_PROMOTION_HELD",
      repair: { params: { reason: "accepted-head-conflict" } },
    });
    // A restart whose pending head was delivered builds nothing (a release is already served).
    loaded.length = 0;
    await expect(
      restartPublication(restartState as never, {}, { activeRecord: {} as never }),
    ).resolves.toBeNull();
    expect(loaded).toEqual([]);
  });

  it("activates a retained-closure server partition added to a running client-only project", async () => {
    expect(first.receipt.sourceOnly.server).toBe(false);
    expect(nativeArtifactOf(first).routes).toEqual([]);
    expect(retainedClosureServerSuccessor.receipt.sourceOnly.server).toBe(true);
    expect(
      nativeArtifactOf(retainedClosureServerSuccessor).nativeSolidDataOperations,
    ).toBeDefined();
    expect(nativeArtifactOf(retainedClosureServerSuccessor).routes).toEqual([
      expect.objectContaining({
        path: "src/operations.tsx/saveValue",
        handler: expect.objectContaining({ kind: "module", export: "saveValue" }),
      }),
    ]);
    const { project, lease } = await projectFixture();
    const allocated = await ports(8);
    let hostProcessesCreated = 0;
    const service = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      (generation) => allocated[generation - 1]!,
      {
        readinessTimeoutMs: 30_000,
        onHostProcessCreated: () => {
          hostProcessesCreated += 1;
        },
      },
    );

    const opening = await service.reconcileAccepted(first, selectorFor(first));
    expect(opening.ok, JSON.stringify(opening)).toBe(true);
    if (!opening.ok) return;
    const launched = opening.active.manifest as LocalProcessResourceManifestV2;
    expect(launched.resources.database).toEqual({ kind: "absent" });
    const successor = await service.reconcileAccepted(
      retainedClosureServerSuccessor,
      selectorFor(retainedClosureServerSuccessor),
    );
    expect(successor.ok, JSON.stringify(successor)).toBe(true);
    if (!successor.ok) return;
    // The running client-only host attaches the database and takes the server partition inline;
    // no host is launched for it.
    const manifest = successor.active.manifest as LocalProcessResourceManifestV2;
    expect(hostProcessesCreated).toBe(1);
    expect(manifest.token).toBe(launched.token);
    expect(manifest.resources.database).toMatchObject({ kind: "borrowed-pglite" });
    await expect(
      fetch(`${await endpointOf(successor)}/health`, {
        headers: { authorization: `Bearer ${manifest.token}` },
      }).then((response) => response.json()),
    ).resolves.toMatchObject({ serving: retainedClosureServerSuccessor.receipt.versionId });
  }, 90_000);

  it("retains invoked server state when a successor keeps the server version but changes the full image", async () => {
    expect(retainedCounterSuccessor.receipt.versionId).toBe(retainedCounterFirst.receipt.versionId);
    const { project, lease } = await projectFixture();
    const allocated = await ports(2);
    const state = new MemoryProjectLifecycleStore();
    let hostProcessesCreated = 0;
    const service = pgliteLifecycle(
      project,
      lease,
      state,
      (generation) => allocated[generation - 1]!,
      {
        onHostProcessCreated: () => {
          hostProcessesCreated += 1;
        },
      },
    );

    const opening = await service.reconcileAccepted(
      retainedCounterFirst,
      selectorFor(retainedCounterFirst),
    );
    expect(opening.ok, JSON.stringify(opening)).toBe(true);
    if (!opening.ok) return;
    const openingRoute = nativeArtifactOf(retainedCounterFirst).routes.find(
      (route) => route.handler.kind === "module" && route.handler.export === "counter",
    );
    if (openingRoute === undefined) throw new Error("retained counter route is missing");
    const invoke = async (
      active: typeof opening,
      publication: BoundProjectPublication,
    ): Promise<unknown> => {
      const route = nativeArtifactOf(publication).routes.find(
        (candidate) =>
          candidate.handler.kind === "module" && candidate.handler.export === "counter",
      );
      if (route === undefined) throw new Error("retained counter route is missing");
      const manifest = active.active.manifest as LocalProcessResourceManifestV2;
      const response = await fetch(`${await endpointOf(active)}/${route.path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${manifest.token}`,
          "content-type": "application/json",
        },
        body: "{}",
      });
      const body = (await response.json()) as { readonly ok?: boolean; readonly value?: unknown };
      expect(response.status, JSON.stringify(body)).toBe(200);
      expect(body.ok).toBe(true);
      return body.value;
    };
    expect(await invoke(opening, retainedCounterFirst)).toBe(1);
    const successor = await service.reconcileAccepted(
      retainedCounterSuccessor,
      selectorFor(retainedCounterSuccessor),
    );
    expect(successor.ok, JSON.stringify(successor)).toBe(true);
    if (!successor.ok) return;
    expect(hostProcessesCreated).toBe(1);
    expect(await invoke(successor, retainedCounterSuccessor)).toBe(2);
  }, 120_000);

  it("keeps launch evidence unchanged across a same-version successor", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const state = new MemoryProjectLifecycleStore();
    let hosts = 0;
    const service = lifecycle(project, lease, state, () => port!, {
      onHostProcessCreated: () => {
        hosts += 1;
      },
    });
    const predecessor = await service.reconcileAccepted(first, selectorFor(first));
    if (!predecessor.ok) throw new Error(predecessor.detail);
    const prior = predecessor.active.manifest as LocalProcessResourceManifestV2;
    const launchDirectory = join(
      project.karstDirectory,
      "runtime",
      "application",
      `.host-${prior.token}`,
    );
    const evidence = ["process.json", "launch-owner.json", "readiness.json"];
    const before = await Promise.all(
      evidence.map((name) => readFile(join(launchDirectory, name), "utf8")),
    );
    const successor = await service.reconcileAccepted(
      sameVersionSecondReceipt,
      selectorFor(sameVersionSecondReceipt),
    );
    expect(successor.ok, JSON.stringify(successor)).toBe(true);
    if (!successor.ok) return;
    expect(hosts).toBe(1);
    expect(successor.active.publication.acceptedRecordId).toBe(
      selectorFor(sameVersionSecondReceipt).acceptedRecordId,
    );
    expect(
      await Promise.all(evidence.map((name) => readFile(join(launchDirectory, name), "utf8"))),
    ).toEqual(before);
    const manifest = successor.active.manifest as LocalProcessResourceManifestV2;
    await expect(readdir(join(project.root, manifest.candidateDirectory))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(join(launchDirectory, "activation-receipt.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  }, 120_000);

  it.each(["successor-host-activated", "successor-reply-before"] as const)(
    "holds an interrupted successor and restores the served predecessor at %s",
    async (faultPoint) => {
      const { project, lease } = await projectFixture();
      const [port] = await ports(1);
      const state = new MemoryProjectLifecycleStore();
      let launched: LaunchedLocalProcess | undefined;
      let severed = false;
      let hosts = 0;
      const service = lifecycle(project, lease, state, () => port!, {
        onHostProcessCreated: () => {
          hosts += 1;
        },
        dependencies: {
          launch: (input) => {
            launched = launchProjectServiceHostChild(nodeProcessLauncher, input);
            return launched;
          },
          checkpoint: async (point) => {
            if (!severed && point === faultPoint) {
              severed = true;
              if (faultPoint === "successor-host-activated") launched?.child.kill("SIGKILL");
              else launched?.activationReply?.destroy();
            }
          },
        },
        readinessTimeoutMs: 15_000,
      });
      const active = await service.reconcileAccepted(first, selectorFor(first));
      if (!active.ok) throw new Error(active.detail);
      service.settleBroadcast!(active.active, { broadcast: true });
      const successor = await service.reconcileAccepted(second, selectorFor(second));
      expect(
        successor,
        JSON.stringify({ successor, inspected: await service.inspect() }),
      ).toMatchObject({ ok: false, candidateDisposition: "permanent", priorActiveRetained: true });
      expect(severed).toBe(true);
      expect(hosts).toBe(2);
      const recovered = await service.readActiveRecord!();
      expect(recovered?.publication.acceptedRecordId).toBe(selectorFor(first).acceptedRecordId);
      if (recovered === undefined) throw new Error("served predecessor was not recovered");
      const manifest = recovered.manifest as LocalProcessResourceManifestV2;
      await expect(
        fetch(`http://${manifest.endpoint.host}:${manifest.endpoint.port}/health`, {
          headers: { authorization: `Bearer ${manifest.token}` },
        }).then((response) => response.json()),
      ).resolves.toMatchObject({ serving: first.receipt.versionId });
    },
    120_000,
  );

  it("cancels an activation after its reply and before broadcast when its host dies", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    let launched: LaunchedLocalProcess | undefined;
    const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      dependencies: {
        launch: (input) => {
          launched = launchProjectServiceHostChild(nodeProcessLauncher, input);
          return launched;
        },
      },
    });
    const prior = await service.reconcileAccepted(first, selectorFor(first));
    if (!prior.ok) throw new Error(prior.detail);
    service.settleBroadcast!(prior.active, { broadcast: true });
    const next = await service.reconcileAccepted(second, selectorFor(second));
    if (!next.ok) throw new Error(next.detail);
    let recoveredEvent: { active: typeof next.active; previous: typeof prior.active } | undefined;
    service.onHostRecovered!((active, previous) => {
      recoveredEvent = { active, previous };
    });
    process.kill(launched!.child.processId!, "SIGKILL");
    await launched!.child.exit;
    expect(() => service.assertActivationCurrent!(next.active.manifest)).toThrow();
    await service.recoverHostLoss!();
    const recovered = await service.readActiveRecord!();
    expect(recovered?.publication.acceptedRecordId).toBe(selectorFor(first).acceptedRecordId);
    expect(recoveredEvent).toEqual({ active: recovered, previous: prior.active });
    if (recovered === undefined) throw new Error("served predecessor was not recovered");
    expect(() => service.assertActivationCurrent!(recovered.manifest)).not.toThrow();
    service.settleBroadcast!(recovered, { broadcast: false });
    // Explicit idempotent retry uses the already-owned current host image.
    expect(() => service.settleBroadcast!(recovered, { broadcast: true })).not.toThrow();
  }, 120_000);

  it("reconciles the served record from the kept publication after host loss", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    let launched: LaunchedLocalProcess | undefined;
    const built: ProjectPublicationActivationSelector[] = [];
    const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      // History is not consulted: the lost host's last active publication is kept.
      publicationAt: async (selector) => {
        built.push(selector);
        throw new TypeError("recovery must not rebuild the served publication");
      },
      dependencies: {
        launch: (input) => {
          launched = launchProjectServiceHostChild(nodeProcessLauncher, input);
          return launched;
        },
      },
    });
    const served = await service.reconcileAccepted(first, selectorFor(first));
    if (!served.ok) throw new Error(served.detail);
    service.settleBroadcast!(served.active, { broadcast: true });
    const lost = launched!;
    process.kill(lost.child.processId!, "SIGKILL");
    await lost.child.exit;
    await service.recoverHostLoss!();
    const recovered = await service.readActiveRecord!();
    expect(recovered?.publication).toEqual(served.active.publication);
    expect(launched).not.toBe(lost);
    expect(built).toEqual([]);
    await expect(service.inspect()).resolves.toMatchObject({ ok: true, status: "active" });
    const manifest = recovered!.manifest as LocalProcessResourceManifestV2;
    await expect(
      fetch(`http://${manifest.endpoint.host}:${manifest.endpoint.port}/health`, {
        headers: { authorization: `Bearer ${manifest.token}` },
      }).then((response) => response.json()),
    ).resolves.toMatchObject({ serving: first.receipt.versionId });
  }, 120_000);

  it("keeps the application unavailable when a lost successor committed changed shapes", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const state = new MemoryProjectLifecycleStore();
    let launched: LaunchedLocalProcess | undefined;
    let severed = false;
    let hosts = 0;
    const service = pgliteLifecycle(project, lease, state, () => port!, {
      onHostProcessCreated: () => {
        hosts += 1;
      },
      processDependencies: {
        launch: (input) => {
          launched = launchProjectServiceHostChild(nodeProcessLauncher, input);
          return launched;
        },
        checkpoint: async (point) => {
          if (!severed && point === "successor-host-activated") {
            severed = true;
            launched?.child.kill("SIGKILL");
          }
        },
      },
    });
    const prior = await service.reconcileAccepted(schemaFirst, selectorFor(schemaFirst));
    if (!prior.ok) throw new Error(prior.detail);
    service.settleBroadcast!(prior.active, { broadcast: true });
    const next = await service.reconcileAccepted(schemaSecond, selectorFor(schemaSecond));
    expect(next).toMatchObject({
      ok: false,
      candidateDisposition: "permanent",
      priorActiveRetained: false,
    });
    expect(severed).toBe(true);
    expect(hosts).toBe(1);
    const unavailable = await service.inspect();
    expect(unavailable, JSON.stringify(unavailable)).toMatchObject({
      ok: false,
      sourceDiagnostic: { code: "KST_DATABASE_EXECUTION_FAILED" },
    });
    expect(await service.readActiveRecord!()).toBeUndefined();
  }, 120_000);

  it("reports the running host's refusal of a successor it could not authenticate", async () => {
    // Fresh state: this case wraps its own host's activation channel.
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const state = new MemoryProjectLifecycleStore();
    let hosts = 0;
    let tamper = true;
    const service = lifecycle(project, lease, state, () => port!, {
      onHostProcessCreated: () => {
        hosts += 1;
      },
      dependencies: {
        launch: (input) => {
          const launched = realHostProcess(input);
          // The first successor's payload names another host-static identity by the time the
          // host reads the command, so the host refuses it before authenticating anything.
          const activationCommand = new Writable({
            write(line: Buffer, _encoding, done) {
              void (async () => {
                if (tamper) {
                  tamper = false;
                  const command = JSON.parse(line.toString("utf8")) as {
                    successor: Record<string, unknown>;
                  };
                  command.successor.hostStaticIdentity = `b3:${"0".repeat(32)}`;
                  line = Buffer.from(`${JSON.stringify(command)}\n`);
                }
                launched.activationCommand!.write(line, done);
              })().catch(done);
            },
            final(done) {
              launched.activationCommand!.end(done);
            },
          });
          return Object.freeze({ ...launched, activationCommand });
        },
      },
    });
    expect((await service.reconcileAccepted(first, selectorFor(first))).ok).toBe(true);
    // The refusal is the host's reply. Before it carried a diagnostic the service read no
    // refusal, waited out the receipt timeout and reported no source diagnostic.
    const refused = await service.reconcileAccepted(second, selectorFor(second));
    expect(refused, JSON.stringify(refused)).toMatchObject({
      ok: false,
      reason: "candidate-failed",
      priorActiveRetained: true,
      sourceDiagnostic: {
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        fault: "system",
        message:
          "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: runtime successor crosses the host-static boundary",
      },
    });
    expect(tamper).toBe(false);
    // The same host then activates the untouched successor.
    const successor = await service.reconcileAccepted(second, selectorFor(second));
    expect(successor.ok, JSON.stringify(successor)).toBe(true);
    expect(hosts).toBe(1);
  }, 120_000);

  it("refuses a command line that is not JSON without quoting it", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    // A JSON syntax error quotes the start of the text it could not read.
    const UNREADABLE = "sk_test_value_1 is no command";
    let tamper = true;
    let replies = "";
    const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      dependencies: {
        launch: (input) => {
          const launched = realHostProcess(input);
          const activationCommand = new Writable({
            write(line: Buffer, _encoding, done) {
              if (tamper) {
                tamper = false;
                line = Buffer.from(`${UNREADABLE}\n`);
              }
              launched.activationCommand!.write(line, done);
            },
            final(done) {
              launched.activationCommand!.end(done);
            },
          });
          const activationReply = new Transform({
            transform(chunk: Buffer, _encoding, done) {
              replies += chunk.toString("utf8");
              done(null, chunk);
            },
          });
          launched.activationReply!.pipe(activationReply);
          return Object.freeze({ ...launched, activationCommand, activationReply });
        },
      },
    });
    expect((await service.reconcileAccepted(first, selectorFor(first))).ok).toBe(true);
    // The refusal names no command, so the service reports the successor as not answered.
    const refused = await service.reconcileAccepted(second, selectorFor(second));
    expect(refused, JSON.stringify(refused)).toMatchObject({
      ok: false,
      reason: "candidate-failed",
      priorActiveRetained: true,
    });
    expect(tamper).toBe(false);
    expect(replies).toContain("activation command line is not JSON");
    expect(`${replies}${JSON.stringify(refused)}`).not.toContain("sk_test");
    const successor = await service.reconcileAccepted(second, selectorFor(second));
    expect(successor.ok, JSON.stringify(successor)).toBe(true);
  }, 120_000);

  it("bounds an environment apply the host never answers: the host is lost and its recovery launch reads the saved file", async () => {
    const VALUE = "sk_test_value_1";
    const TIMEOUT_MS = 15_000;
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const launches: LaunchedLocalProcess[] = [];
    /** What the host gets of the next `environment-apply` line: it whole, a malformed one, or nothing. */
    let line: "pass" | "malform" | "drop" = "pass";
    const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      readinessTimeoutMs: TIMEOUT_MS,
      dependencies: {
        launch: (input) => {
          const launched = launchProjectServiceHostChild(nodeProcessLauncher, input);
          const activationCommand = new Writable({
            write(chunk: Buffer, _encoding, done) {
              const text = chunk.toString("utf8");
              if (text.startsWith('{"revision":1,"kind":"environment-apply"')) {
                if (line === "drop") {
                  done();
                  return;
                }
                if (line === "malform") {
                  const command = JSON.parse(text) as Record<string, unknown>;
                  chunk = Buffer.from(`${JSON.stringify({ ...command, names: "A" })}\n`);
                }
              }
              launched.activationCommand!.write(chunk, done);
            },
            final(done) {
              launched.activationCommand!.end(done);
            },
          });
          const wrapped = Object.freeze({ ...launched, activationCommand });
          launches.push(wrapped);
          return wrapped;
        },
      },
    });
    const save = async (environment: Readonly<Record<string, string>>) => {
      await writeFile(
        join(project.root, ".env"),
        Object.entries(environment)
          .map(([name, value]) => `${name}=${value}\n`)
          .join(""),
      );
      return (await service.applyEnvironment(environment)).applied;
    };
    const served = await service.reconcileAccepted(first, selectorFor(first));
    if (!served.ok) throw new Error(served.detail);
    service.settleBroadcast!(served.active, { broadcast: true });

    // A line the host cannot own changes nothing, and its answer names nothing of the line.
    line = "malform";
    expect(await save({ APP_S4_KEY: VALUE })).toEqual({
      outcome: "failed",
      code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
      reason: "environment-apply-malformed",
    });
    // The same host takes the next save, sent again although the file did not move.
    line = "pass";
    expect(["in-place", "generation", "no-server-code"]).toContain(
      (await save({ APP_S4_KEY: VALUE })).outcome,
    );
    expect(launches).toHaveLength(1);

    // No answer: the save does not wait past the bound, and the host is lost as an exited one is.
    line = "drop";
    const sent = Date.now();
    const saved = { APP_S4_KEY: VALUE, PUBLIC_S4_SITE: "Demo" };
    expect(await save(saved)).toEqual({
      outcome: "failed",
      code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
      reason: "host-lost",
    });
    expect(Date.now() - sent).toBeGreaterThanOrEqual(TIMEOUT_MS - 500);
    await service.recoverHostLoss!();
    expect(launches).toHaveLength(2);
    await launches[0]!.child.exit;
    const recovered = await service.readActiveRecord!();
    expect(recovered?.publication).toEqual(served.active.publication);
    expect(
      localProcessPublicEnvironment(
        project.root,
        recovered!.manifest as LocalProcessResourceManifestV2,
      ),
    ).toEqual({ PUBLIC_S4_SITE: "Demo" });
    // The relaunched host holds the file: the same save sends nothing (a sent line is dropped here).
    expect(await save(saved)).toEqual({ outcome: "in-place" });
    await expect(service.stop()).resolves.toMatchObject({ ok: true });
    // With no host child the next launch reads the file.
    expect(await save(saved)).toEqual({ outcome: "not-running" });
  }, 180_000);

  it("asks for a restart when no command channel reaches the live host child", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      dependencies: {
        launch: (input) => {
          const { activationCommand: _command, ...launched } = launchProjectServiceHostChild(
            nodeProcessLauncher,
            input,
          );
          return Object.freeze(launched);
        },
      },
    });
    expect((await service.reconcileAccepted(first, selectorFor(first))).ok).toBe(true);
    await writeFile(join(project.root, ".env"), "APP_S4_KEY=sk_test_value_1\n");
    expect(await service.applyEnvironment({ APP_S4_KEY: "sk_test_value_1" })).toEqual({
      applied: { outcome: "restart-required" },
    });
    await expect(service.stop()).resolves.toMatchObject({ ok: true });
  }, 120_000);

  it("ends a host whose serving state stopped and serves the refused successor from a fresh host", async () => {
    // Fresh state: this case breaks its own host's module directory and wraps its reply channel.
    const { project, lease } = await projectFixture();
    const allocated = await ports(12);
    const state = new MemoryProjectLifecycleStore();
    const fault = disposalFault(project.karstDirectory);
    let hosts = 0;
    let host: LaunchedLocalProcess | undefined;
    const successors: ReturnType<typeof lineIdsOf>[] = [];
    const service = pgliteLifecycle(
      project,
      lease,
      state,
      (generation) => allocated[generation - 1]!,
      {
        onHostProcessCreated: () => {
          hosts += 1;
        },
        processDependencies: {
          launch: (input) => {
            const launched = realHostProcess(input);
            host ??= launched;
            // The service removes the host's directory once it has the reply; unlock it first, in
            // the same turn, so the reply still reaches the service before the host's exit does.
            const activationReply = new Transform({
              transform(chunk: Buffer, _encoding, done) {
                fault.unlock();
                done(null, chunk);
              },
            });
            launched.activationReply!.pipe(activationReply);
            // Each line is one write: a successor line's deploy ids.
            const activationCommand = new Transform({
              transform(chunk: Buffer, _encoding, done) {
                const line = JSON.parse(chunk.toString("utf8")) as Record<string, unknown>;
                if (line["revision"] === 2 && "successor" in line)
                  successors.push(lineIdsOf((line["successor"] as { artifact: unknown }).artifact));
                done(null, chunk);
              },
            });
            activationCommand.pipe(launched.activationCommand!);
            return Object.freeze({ ...launched, activationReply, activationCommand });
          },
          checkpoint: fault.checkpoint,
        },
      },
    );
    const opening = await service.reconcileAccepted(
      retainedClosureServerSuccessor,
      selectorFor(retainedClosureServerSuccessor),
    );
    expect(opening.ok, JSON.stringify(opening)).toBe(true);
    if (!opening.ok) return;
    const openingEndpoint = await endpointOf(opening);
    const deadHostToken = (opening.active.manifest as LocalProcessResourceManifestV2).token;
    const runtimeDirectory = join(project.karstDirectory, "runtime", "application");
    const deadHostEntries = async (): Promise<string[]> =>
      (await readdir(runtimeDirectory)).filter((entry) => entry.includes(deadHostToken));
    expect(await deadHostEntries()).not.toEqual([]);

    fault.arm();
    const refused = await service.reconcileAccepted(
      retainedCounterFirst,
      selectorFor(retainedCounterFirst),
    );
    expect(fault.armed).toBe(false);
    // The host switched to the successor and then failed to dispose the prior version. It can
    // serve neither, so it is gone: the service records no active runtime, never a retained prior.
    expect(refused, JSON.stringify(refused)).toMatchObject({
      ok: false,
      reason: "candidate-failed",
      priorActiveRetained: false,
      sourceDiagnostic: {
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        fault: "system",
        repair: { id: "republish-version" },
      },
    });
    expect(hosts).toBe(1);
    expect(host?.child.exitState()).toMatchObject({ signal: "SIGKILL" });
    await expect(fetch(`${openingEndpoint}/health`)).rejects.toThrow();
    await expect(state.read()).resolves.toMatchObject({
      phase: {
        kind: "stopped",
        lastAccepted: {
          acceptedRecordId: selectorFor(retainedClosureServerSuccessor).acceptedRecordId,
        },
        retainedManifests: [{ token: deadHostToken }],
      },
    });
    // The dead host's prior version was stopped with it: nothing of that host stays on disk.
    expect(await deadHostEntries()).toEqual([]);

    // The pending delivery's retry is this second reconcile; it starts a fresh host.
    const successor = await service.reconcileAccepted(
      retainedCounterFirst,
      selectorFor(retainedCounterFirst),
    );
    expect(successor.ok, JSON.stringify(successor)).toBe(true);
    expect(hosts).toBe(2);
    expect(await retainedCounterCall(successor)).toMatchObject({ ok: true, value: 1 });
    expect(await deadHostEntries()).toEqual([]);
    if (!successor.ok) return;
    // The fresh host retains nothing of the dead one's: its boot line carries every id inline,
    // and its next successor line relies on exactly the boot image's ids.
    const boot = await bootLineIds(
      project.root,
      successor.active.manifest as LocalProcessResourceManifestV2,
    );
    expect(boot.inline).toEqual(boot.ids);
    const lines = successors.length;
    const next = await service.reconcileAccepted(
      retainedCounterSuccessor,
      selectorFor(retainedCounterSuccessor),
    );
    expect(next.ok, JSON.stringify(next)).toBe(true);
    expect(hosts).toBe(2);
    expect(successors).toHaveLength(lines + 1);
    const line = successors.at(-1)!;
    expect(line.inline).toEqual(outsideOf(line.ids, boot.ids));
    expect(line.inline.size).toBeLessThan(line.ids.size);
  }, 120_000);

  it("ends a host whose drained prior version fails disposal after the successor was activated", async () => {
    // Fresh state: this case breaks its own host's module directory and holds a request open.
    const { project, lease } = await projectFixture();
    const allocated = await ports(12);
    const state = new MemoryProjectLifecycleStore();
    const fault = disposalFault(project.karstDirectory);
    let hosts = 0;
    let host: LaunchedLocalProcess | undefined;
    const service = pgliteLifecycle(
      project,
      lease,
      state,
      (generation) => allocated[generation - 1]!,
      {
        onHostProcessCreated: () => {
          hosts += 1;
        },
        processDependencies: {
          launch: (input) => {
            const launched = realHostProcess(input);
            host ??= launched;
            return launched;
          },
          checkpoint: fault.checkpoint,
        },
      },
    );
    const opening = await service.reconcileAccepted(
      retainedClosureServerSuccessor,
      selectorFor(retainedClosureServerSuccessor),
    );
    expect(opening.ok, JSON.stringify(opening)).toBe(true);
    if (!opening.ok) return;
    const openingManifest = opening.active.manifest as LocalProcessResourceManifestV2;
    // The host pins a request's version when its headers arrive and reads the body afterwards,
    // so a request whose body is still open keeps the prior version pinned across the switch.
    const held = httpRequest({
      host: openingManifest.endpoint.host,
      port: openingManifest.endpoint.port,
      path: `/${nativeArtifactOf(retainedClosureServerSuccessor).routes[0]!.path}`,
      method: "POST",
      headers: {
        authorization: `Bearer ${openingManifest.token}`,
        "content-type": "application/json",
        expect: "100-continue",
      },
    });
    const settled = new Promise<void>((resolve, reject) => {
      held.once("response", (response) => {
        response.resume();
        response.once("end", resolve);
      });
      held.once("error", reject);
    });
    // A case that fails before it awaits this reports its own failure, not the cut request.
    settled.catch(() => {});
    await new Promise<void>((resolve) => {
      held.once("continue", resolve);
    });

    fault.arm();
    const successor = await service.reconcileAccepted(
      retainedCounterFirst,
      selectorFor(retainedCounterFirst),
    );
    expect(fault.armed).toBe(false);
    // Nothing was disposed at the switch, so the activation succeeds in the same host.
    expect(successor.ok, JSON.stringify(successor)).toBe(true);
    expect(hosts).toBe(1);
    expect(await retainedCounterCall(successor)).toMatchObject({ ok: true, value: 1 });

    // The last request on the prior version ends; its disposal fails with no activation to refuse.
    held.end("[]");
    await settled;
    expect(await host!.child.exit).toMatchObject({ signal: "SIGKILL" });
    // The service finds no runtime behind its active record instead of a healthy host.
    expect(await service.inspectSnapshot()).toMatchObject({
      ok: false,
      reason: "runtime-unproved",
    });

    // No delivery is pending, so nothing retries. The next reconcile starts a fresh host.
    fault.unlock();
    const recovered = await service.reconcileAccepted(
      retainedCounterFirst,
      selectorFor(retainedCounterFirst),
    );
    expect(recovered.ok, JSON.stringify(recovered)).toBe(true);
    expect(hosts).toBe(2);
    expect(await retainedCounterCall(recovered)).toMatchObject({ ok: true, value: 1 });
  }, 120_000);

  it("keeps one host across a successor and replaces it on installation epoch change", async () => {
    const { project, lease } = await projectFixture();
    const [port, replacementPort] = await ports(2);
    const state = new MemoryProjectLifecycleStore();
    let hosts = 0;
    const service = lifecycle(project, lease, state, () => port!, {
      installationEpochIdentity: `b3:${"a".repeat(32)}`,
      onHostProcessCreated: () => {
        hosts += 1;
      },
      readinessTimeoutMs: 15_000,
    });
    const a = await service.reconcileAccepted(first, selectorFor(first));
    const b = await service.reconcileAccepted(second, selectorFor(second));
    expect(a.ok, JSON.stringify(a)).toBe(true);
    expect(b.ok, JSON.stringify(b)).toBe(true);
    expect(hosts).toBe(1);
    if (!b.ok) return;

    const replacementService = lifecycle(project, lease, state, () => replacementPort!, {
      installationEpochIdentity: `b3:${"b".repeat(32)}`,
      onHostProcessCreated: () => {
        hosts += 1;
      },
    });
    const replaced = await replacementService.reconcileAccepted(first, selectorFor(first));
    expect(replaced.ok, JSON.stringify(replaced)).toBe(true);
    expect(hosts).toBe(2);
    if (!replaced.ok) return;
    const replacedEvidence = replaced.active.readiness.evidence as {
      readonly responder: { readonly processId: number };
    };
    const successorEvidence = b.active.readiness.evidence as {
      readonly responder: { readonly processId: number };
    };
    expect(replacedEvidence.responder.processId).not.toBe(successorEvidence.responder.processId);
    expect((replaced.active.manifest as LocalProcessResourceManifestV2).endpoint.port).toBe(
      replacementPort,
    );
  }, 120_000);

  it("production recovery reactivates exact durable promotion and clean close kills its owned child", async () => {
    const { project, lease: bootstrapLease } = await projectFixture();
    await bootstrapLease.close();
    untrack(leases, bootstrapLease);
    const browserPort = await reserveLoopbackPort();
    const durable = await bootstrapAcceptedHistoryDelivery(project, browserPort);
    const durablePublication = durable.publication;
    const crashedLease = await acquireProjectMutationLease(project);
    leases.push(crashedLease);
    const seedPort = await reserveLoopbackPort();
    const crashedLifecycle = createProjectPgliteLifecycle({
      project,
      lease: crashedLease,
      publicationAt: async () => durablePublication,
      serverHostChildEntryPath,
      workerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
      portForGeneration: () => seedPort,
      installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
    });
    lifecycles.push(crashedLifecycle);
    const active = await crashedLifecycle.reconcileAccepted(durablePublication, durable.selector);
    if (!active.ok) throw new Error(active.detail);
    const crashedEndpoint = (active.active.readiness.evidence as { readonly endpoint: string })
      .endpoint;
    await expect(fetch(`${crashedEndpoint}/health`)).resolves.toMatchObject({ status: 200 });

    const recovered = await startAfterManualCrash({
      project,
      browserPort,
      crashedLease,
      crashedLifecycle,
      activeManifest: active.active.manifest as LocalProcessResourceManifestV2,
    });
    const live = await recovered.status();
    if (live.application.kind !== "active") {
      throw new Error(
        `production recovery did not reactivate application: ${JSON.stringify(live)}`,
      );
    }
    expect(live.application).toMatchObject({
      kind: "active",
      acceptedHead: durablePublication.receipt.acceptedHead,
      publicationRef: durablePublication.receipt.publicationRef,
      versionId: durablePublication.receipt.versionId,
      lifecycleGeneration: expect.any(Number),
    });
    expect(live.promotion).toMatchObject({
      kind: "served",
      availability: "active",
      acceptedHead: durablePublication.receipt.acceptedHead,
      publicationRef: durablePublication.receipt.publicationRef,
      versionId: durablePublication.receipt.versionId,
    });
    if (live.application.kind !== "active" || live.promotion.kind !== "served") {
      throw new Error(
        "production recovery did not expose active application and served promotion truth",
      );
    }
    expect(live.application.lifecycleGeneration).toBeGreaterThan(active.active.manifest.generation);
    expect((await browserSnapshot(recovered.browserUrl)).release).toMatchObject({
      publicationRef: durablePublication.receipt.publicationRef,
      versionId: durablePublication.receipt.versionId,
      projectId: durablePublication.receipt.projectId,
    });
    await expect(fetch(`${crashedEndpoint}/health`)).rejects.toThrow();

    const activeEndpoint = `http://${live.application.endpoint.host}:${live.application.endpoint.port}`;
    await recovered.close();
    untrack(productionServices, recovered);
    await expect(fetch(`${activeEndpoint}/health`)).rejects.toThrow();
    const stopped = await inspectStoppedProject(project);
    expect(stopped.application).toMatchObject({
      kind: "inactive",
      lifecycleState: "service-stopped",
    });
    expect(stopped.promotion).toEqual({ kind: "unavailable", reason: "not-composed" });

    // A plain restart's exact reopen is final-runtime "serves final opening and native successor,
    // then reopens the exact accepted record"; this restart builds its publication from accepted
    // history.
    const projectDependencies = await acquireFixtureDependencies(project.root);
    const rederived = await startNodeProjectService(
      project,
      { browserPort },
      {
        projectDependencies,
        installedRuntimePackageRoot:
          TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,
        serverHostChildEntryPath,
        pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
      },
    );
    productionServices.push(rederived);
    const rederivedStatus = await rederived.status();
    expect(rederivedStatus.application, JSON.stringify(rederivedStatus)).toMatchObject({
      kind: "active",
      publicationRef: durablePublication.receipt.publicationRef,
      versionId: durablePublication.receipt.versionId,
    });
    if (rederivedStatus.application.kind !== "active") {
      throw new Error("production restart did not expose active application truth");
    }
    expect(rederivedStatus.application.lifecycleGeneration).toBeGreaterThan(
      live.application.lifecycleGeneration,
    );
    expect(rederivedStatus.promotion).toMatchObject({
      kind: "served",
      availability: "active",
      publicationRef: durablePublication.receipt.publicationRef,
      versionId: durablePublication.receipt.versionId,
    });
    expect(rederivedStatus.diagnostics).not.toContainEqual(
      expect.objectContaining({
        code: "KST_PROMOTION_HELD",
      }),
    );
    expect((await browserSnapshot(rederived.browserUrl)).release).toMatchObject({
      publicationRef: durablePublication.receipt.publicationRef,
      versionId: durablePublication.receipt.versionId,
    });
  }, 90_000);

  it("production recovery does not serve prior truth for a needs-bootstrap Session", async () => {
    const { project, lease: fixtureLease } = await projectFixture();
    await fixtureLease.close();
    untrack(leases, fixtureLease);
    const browserPort = await reserveLoopbackPort();
    await mkdir(join(project.karstDirectory, "runtime"), { recursive: true, mode: 0o700 });
    const crashedLease = await acquireProjectMutationLease(project);
    leases.push(crashedLease);
    const reservePort = await reserveLoopbackPort();
    const crashedLifecycle = createProjectLocalProcessLifecycle({
      project,
      lease: crashedLease,
      publicationAt: storedPublicationAt,
      serverHostChildEntryPath,
      portForGeneration: () => reservePort,
      installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
      readinessTimeoutMs: 60_000,
    });
    lifecycles.push(crashedLifecycle);
    const active = await crashedLifecycle.reconcileAccepted(first, selectorFor(first));
    if (!active.ok) throw new Error(active.detail);
    const crashedEndpoint = (active.active.readiness.evidence as { readonly endpoint: string })
      .endpoint;
    const held = await startAfterManualCrash({
      project,
      browserPort,
      crashedLease,
      crashedLifecycle,
      activeManifest: active.active.manifest as LocalProcessResourceManifestV2,
    });
    expect(await browserSnapshotResponse(held.browserUrl)).toMatchObject({ status: 503 });
    const status = await held.status();
    expect(status.session.kind).toBe("needs-bootstrap");
    expect(status.promotion).toEqual({ kind: "none" });
    expect(status.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_PROJECT_BOOTSTRAP_REFUSED",
      }),
    );
    await held.close();
    untrack(productionServices, held);
    await expect(fetch(`${crashedEndpoint}/health`)).rejects.toThrow();
  }, 90_000);

  // The fresh-lease inspect variant is local-process-activation-adapter "restores a prior active
  // under the same lease and stops it under a fresh lease…".
  it("a fresh lease reconcile cleans an interrupted bootstrap's prior active before rewriting ownership", async () => {
    const { project, lease: firstLease } = await projectFixture();
    const [activePort, candidatePort] = await ports(2);
    const state = new MemoryProjectLifecycleStore();
    const firstService = lifecycle(project, firstLease, state, (generation) =>
      generation === 1 ? activePort! : candidatePort!,
    );
    const active = await firstService.reconcileAccepted(first, selectorFor(first));
    const oldEndpoint = await endpointOf(active);
    const current = await state.read();
    if (current?.phase.kind !== "active") throw new Error("active fixture is missing");
    const interrupted: ProjectLifecycleRecordV2 = Object.freeze({
      ...current,
      generation: current.generation + 1,
      phase: Object.freeze({
        kind: "bootstrapping" as const,
        candidateGeneration: current.generation + 1,
        publication: bindingFor(second),
        previousActive: current.phase.active,
      }),
    });
    await expect(state.write(interrupted, current.generation)).resolves.toBe("written");
    await firstLease.close();
    leases.splice(leases.indexOf(firstLease), 1);
    lifecycles.splice(lifecycles.indexOf(firstService), 1);
    const nextLease = await acquireProjectMutationLease(project);
    leases.push(nextLease);
    const resumed = lifecycle(project, nextLease, state, (generation) =>
      generation === 1 ? activePort! : candidatePort!,
    );

    await expect(resumed.reconcileAccepted(second, selectorFor(second))).resolves.toMatchObject({
      ok: true,
      kind: "active",
      active: { publication: { acceptedVersionId: second.receipt.versionId } },
    });
    await expect(fetch(`${oldEndpoint}/health`)).rejects.toThrow();
  }, 120_000);
});
