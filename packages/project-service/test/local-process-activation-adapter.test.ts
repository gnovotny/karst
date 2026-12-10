// Local-process lifecycle: activation binding, custom-process refusals, the process adapter, retirement, and destroy.
import { createUserAssertionSigner } from "@karst/app-host/user-assertion";
import { createServer } from "node:http";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, symlink, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { Transform } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { ProcessIdentity } from "@karst/os";
import { nodeProcessIdentity } from "@karst/os/node";
import { publishLaunchOwner } from "../src/project-service-host-child.js";
import { ed25519Generate, formatEd25519Key, hashCanonicalId } from "@karst/crypto";
import {
  ownProductionHostPublicationRecord,
  SERVER_SUCCESSOR_FILE,
  verifyServerSuccessorDigest,
} from "@karst/app-host/production-host-boot";
import { writeProductionTenantDeployment } from "../src/tenant-activation-publisher.js";
import { main as tenantActivationPublisherCommand } from "../src/tenant-activation-publisher-command.js";
import { decodeNfSuccessorV1 } from "@karst/nf-core";
import {
  decodeAcceptedServerArtifact,
  issuedServerRecordOf,
  storedServerRecordOf,
} from "@karst/app-host/publication";
import { projectServerDataBytes, projectServerPieceSource } from "../src/publication-reader.js";
import { releaseImageIdOfArtifact } from "@karst/app-host";
import {
  HostContent,
  decodeIssuerProductionDeployArtifact,
  decodeProductionDeployArtifact,
} from "@karst/app-host/production-deploy-artifact";
import type { BoundProjectPublication } from "../src/publication-store.js";
import { projectPublishedFileBytes } from "../src/publication-reader.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import { nodeProjectSecretsFileSystem } from "../src/node-adapters.js";
import { projectEnvironmentFile } from "../src/project-env.js";
import { createProjectSecretsCommands } from "../src/project-secrets.js";
import type { ProjectPgliteLifecycle } from "../src/pglite-infrastructure.js";
import {
  MemoryProjectLifecycleStore,
  NodeLocalProcessAdapter,
  localProcessPublicEnvironment,
  localProcessServerSide,
  bindProductionHostActivationInput,
  canonicalShapesForPublishedProject,
  PRODUCTION_HOST_PROCESS_TENANT_ID,
  type LaunchedLocalProcess,
  type LocalProcessResourceManifestV2,
} from "../src/local-process-lifecycle.js";
import { ownLocalProcessManifest } from "../src/local-process-manifest.js";
import { canonicalPublicationJson } from "../src/publication-receipt.js";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { canonicalDigest } from "../src/atomic-store.js";
import type { ProjectLifecycleRecordV2 } from "../src/project-lifecycle.js";
import { TEST_INSTALLED_RUNTIME_AUTHORITY } from "./project-dependencies-fixture.js";
import {
  useLocalProcessSuite,
  TEST_LAUNCH,
  TEST_PUBLISHER,
  UnsafeProjectLifecycleStore,
  bindingFor,
  close,
  customProcess,
  endpointOf,
  generationPorts,
  envReader,
  expectedActivationInput,
  first,
  interpretedFirst,
  leases,
  lifecycle,
  sqliteLifecycle,
  lifecycles,
  listen,
  nativeArtifactOf,
  ports,
  pgliteLifecycle,
  projectFixture,
  activationFor,
  realHostProcess,
  roots,
  sameVersionSecondReceipt,
  schemaFirst,
  schemaCanaryClient,
  canaryClient,
  second,
  selectorFor,
  serverHostChildEntryPath,
  storedInterpreted,
  storedPublicationAt,
  untrack,
  waitForFile,
  waitUntil,
  waitUntilAsync,
} from "./local-process-fixture.js";

useLocalProcessSuite([
  "first",
  "second",
  "sameVersionSecondReceipt",
  "interpretedFirst",
  "storedInterpreted",
  "schemaFirst",
  "envReader",
  "schemaCanaryClient",
  "canaryClient",
]);

describe("project local-process lifecycle", () => {
  async function interruptedRetirementFixture(observation: "absent" | "unproved") {
    const { project, lease } = await projectFixture();
    const [retiringPort, activePort] = await ports(2);
    const state = new MemoryProjectLifecycleStore();
    const service = lifecycle(project, lease, state, () => retiringPort!);
    const firstResult = await service.reconcileAccepted(first, selectorFor(first));
    const retiringEndpoint = await endpointOf(firstResult);
    const current = await state.read();
    if (current?.phase.kind !== "active") throw new Error("retiring fixture is missing");
    const retiring = current.phase.active;
    const candidateGeneration = current.generation + 1;
    const candidateAdapter = new NodeLocalProcessAdapter({
      project,
      lease,
      publicationAt: storedPublicationAt,
      installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
      serverHostChildEntryPath,
      portForGeneration: () => activePort!,
    });
    const publication = bindingFor(second);
    const manifest = await candidateAdapter.prepareCandidate({
      projectRoot: project.root,
      lease: Object.freeze({
        root: lease.root,
        socketPath: lease.socketPath,
        dev: lease.identity.dev,
        ino: lease.identity.ino,
        ownershipToken: lease.ownershipToken!,
      }),
      generation: candidateGeneration,
      publication,
    });
    const readiness = await candidateAdapter.startAndProveReady(manifest, publication);
    const selected = Object.freeze({ publication, manifest, readiness });
    const interrupted: ProjectLifecycleRecordV2 = Object.freeze({
      ...current,
      generation: current.generation + 1,
      phase: Object.freeze({ kind: "active" as const, active: selected, retiring }),
    });
    await expect(state.write(interrupted, current.generation)).resolves.toBe("written");
    const selectedPid = readiness.evidence.responder.processId;
    if (observation === "absent") {
      await candidateAdapter.cleanupCandidate(manifest);
    } else {
      process.kill(selectedPid, "SIGSTOP");
    }

    return {
      activePort,
      candidateAdapter,
      interrupted,
      manifest,
      project,
      lease,
      readiness,
      retiring,
      retiringEndpoint,
      retiringPort,
      selectedPid,
      service: lifecycle(project, lease, state, () => activePort!),
      state,
    };
  }

  async function cleanupInterruptedRetirement(
    fixture: Awaited<ReturnType<typeof interruptedRetirementFixture>>,
    resumeSelected: boolean,
  ) {
    if (resumeSelected) {
      try {
        process.kill(fixture.selectedPid, "SIGCONT");
      } catch {
        /* already stopped */
      }
    }
    await Promise.allSettled([
      fixture.candidateAdapter.cleanupCandidate(fixture.manifest),
      new NodeLocalProcessAdapter({
        project: fixture.project,
        lease: fixture.lease,
        publicationAt: storedPublicationAt,
        installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
        serverHostChildEntryPath,
        portForGeneration: () => fixture.retiringPort!,
      }).cleanupCandidate(fixture.retiring.manifest),
    ]);
  }
  it("puts this service's assertion key in every launch's payload, across a restart", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const userAssertion = createUserAssertionSigner("pii1_payload").verification;
    const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      userAssertion,
    });
    const payloadOf = async (manifest: unknown) =>
      JSON.parse(
        await readFile(
          join(project.root, (manifest as LocalProcessResourceManifestV2).payloadPath),
          "utf8",
        ),
      ) as { readonly userAssertion?: unknown };
    const started = await service.reconcileAccepted(first, selectorFor(first));
    expect(started.ok, JSON.stringify(started)).toBe(true);
    if (!started.ok) return;
    expect((await payloadOf(started.active.manifest)).userAssertion).toEqual(userAssertion);
    await expect(service.stop()).resolves.toMatchObject({ ok: true, kind: "stopped" });
    const restarted = await service.reconcileAccepted(first, selectorFor(first));
    expect(restarted.ok, JSON.stringify(restarted)).toBe(true);
    if (!restarted.ok) return;
    expect((await payloadOf(restarted.active.manifest)).userAssertion).toEqual(userAssertion);
    await service.stop();
  });

  it("starts one exact publication, preserves stopped state, and restarts with fresh launch provenance", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const state = new MemoryProjectLifecycleStore();
    // A folder-sourced restart's recovery starts on the gate hook: after the gate opens, before
    // the child is ready.
    const launchOrder: string[] = [];
    const service = lifecycle(project, lease, state, () => port!, {
      onHostProcessCreated: () => launchOrder.push("created"),
      onHostGateOpened: () => launchOrder.push("gate-opened"),
      dependencies: {
        checkpoint: async (point) => {
          if (point === "gate-open" || point === "readiness-channel") launchOrder.push(point);
        },
      },
    });
    const result = await service.reconcileAccepted(first, selectorFor(first));
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(launchOrder).toEqual(["created", "gate-open", "gate-opened", "readiness-channel"]);
    expect(result.active.manifest).toMatchObject({
      projectRoot: ".",
      acceptedVersionId: first.receipt.versionId,
      generation: 1,
      resources: {
        database: { kind: "absent" },
        schema: { kind: "absent" },
        container: { kind: "absent" },
      },
    });
    expect(result.active.readiness).toMatchObject({
      generation: 1,
      acceptedVersionId: first.receipt.versionId,
      manifestDigest: result.active.manifest.manifestDigest,
      evidence: { kind: "local-process-readiness-v4", httpStatus: 200 },
    });
    expect(result.active.readiness.evidence).not.toHaveProperty("module");
    // The local host has no client-module route: the gateway serves client files to browsers.
    const coldResponse = await fetch(`${await endpointOf(result)}${first.receipt.coldModule!.url}`);
    expect(coldResponse.status).toBe(405);
    expect(await coldResponse.json()).toMatchObject({
      ok: false,
      code: "KST_HTTP_METHOD_NOT_ALLOWED",
    });
    const payload = JSON.parse(
      await readFile(
        join(project.root, (result.active.manifest as LocalProcessResourceManifestV2).payloadPath),
        "utf8",
      ),
    ) as {
      readonly productionHostBootEnvelope: {
        readonly payload: {
          readonly projectShapeActivationInput: unknown;
          readonly launch: unknown;
        };
        readonly seal: string;
      };
      readonly artifactBase64: string;
      readonly childCheckpoints?: true;
    };
    expect(payload.productionHostBootEnvelope.payload.projectShapeActivationInput).toEqual(
      await expectedActivationInput(first),
    );
    expect(payload.productionHostBootEnvelope.payload.projectShapeActivationInput).toMatchObject({
      tenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      moduleId: first.receipt.versionId,
      shapes: [],
      acceptedSelector: selectorFor(first),
    });
    const stylesheet = first.material.files.find(
      (file) =>
        file.storageKey ===
        `assets/style.${first.receipt.stylesheetGraph.artifactId.slice("b3:".length)}.css`,
    );
    const serverArtifact = first.material.files.find((file) => file.role === "server-artifact");
    if (stylesheet === undefined || serverArtifact === undefined) {
      throw new Error("final publication fixture is missing its stylesheet or server artifact");
    }
    // A fresh host retains nothing: the boot line carries every host asset inline by id.
    const wire = JSON.parse(Buffer.from(payload.artifactBase64, "base64").toString("utf8")) as {
      readonly revision: number;
      readonly assets: readonly Readonly<Record<string, unknown>>[];
    };
    expect(wire.revision).toBe(4);
    expect(
      wire.assets.find((asset) => asset.path === stylesheet.servedPath.slice(1)),
    ).toMatchObject({ id: stylesheet.digest });
    // It carries no client module, client data or client manifest.
    const clientFiles = first.material.files.filter(
      (file) =>
        file.role === "client-module" ||
        file.role === "client-data" ||
        file.role === "client-manifest",
    );
    expect(clientFiles.map((file) => file.storageKey)).toEqual(
      expect.arrayContaining([
        first.receipt.coldModule!.url.slice(1),
        "assets/client-revision.json",
      ]),
    );
    const clientPaths = new Set(clientFiles.map((file) => file.storageKey));
    expect(wire.assets.filter((asset) => clientPaths.has(asset.path as string))).toEqual([]);
    expect(new Set(wire.assets.map((asset) => asset.id)).size).toBe(
      wire.assets.filter((asset) => Object.hasOwn(asset, "bytesBase64")).length,
    );
    const content = new HostContent();
    const deployed = decodeIssuerProductionDeployArtifact(wire, content, "test-revision");
    expect(deployed).toMatchObject({
      v: first.receipt.versionId,
      tenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      assets: expect.arrayContaining([
        expect.objectContaining({
          path: stylesheet.servedPath.slice(1),
          bytesBase64: Buffer.from(projectPublishedFileBytes(stylesheet)).toString("base64"),
        }),
      ]),
    });
    const accepted = decodeAcceptedServerArtifact(
      projectPublishedFileBytes(serverArtifact),
      projectServerPieceSource(first.material.files),
    );
    expect(deployed.routes).toEqual(accepted.routes);
    expect(deployed.nfProto).toEqual(accepted.nfProto);
    expect(Object.hasOwn(payload, "files")).toBe(false);
    // An observing checkpoint dependency asks the child to report its own checkpoints.
    expect(payload.childCheckpoints).toBe(true);
    expect(payload).not.toHaveProperty("userAssertion");
    // The verification key crosses on its own descriptor, never in the payload; only the seal is here.
    expect(canonicalPublicationJson(payload)).not.toMatch(/"ed25519:[A-Za-z0-9_-]{43}"/u);

    const endpoint = await endpointOf(result);
    await expect(service.stop()).resolves.toMatchObject({ ok: true, kind: "stopped" });
    expect(await state.read()).toMatchObject({
      phase: { kind: "stopped", lastAccepted: { publicationRef: first.receipt.publicationRef } },
    });
    await expect(fetch(`${endpoint}/health`)).rejects.toThrow();
    const restarted = await service.reconcileAccepted(first, selectorFor(first));
    expect(restarted.ok, JSON.stringify(restarted)).toBe(true);
    if (!restarted.ok) return;
    const restartedPayload = JSON.parse(
      await readFile(
        join(
          project.root,
          (restarted.active.manifest as LocalProcessResourceManifestV2).payloadPath,
        ),
        "utf8",
      ),
    ) as typeof payload;
    expect(restartedPayload.productionHostBootEnvelope.payload.projectShapeActivationInput).toEqual(
      payload.productionHostBootEnvelope.payload.projectShapeActivationInput,
    );
    expect(restartedPayload.productionHostBootEnvelope.payload.launch).not.toEqual(
      payload.productionHostBootEnvelope.payload.launch,
    );
    expect(restartedPayload.productionHostBootEnvelope.seal).not.toBe(
      payload.productionHostBootEnvelope.seal,
    );
  }, 120_000);

  it("boots an unobserved child to readiness while the service thread is held", async () => {
    // A folder-sourced restart's recovery holds the service thread from the gate hook on. A child
    // that waited for an acknowledgement at any checkpoint could not reach readiness until the
    // thread is free.
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const runtimeRoot = join(project.root, ".karst/runtime/application");
    let readyWhileHeld = false;
    const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      onHostGateOpened: () => {
        const wait = new Int32Array(new SharedArrayBuffer(4));
        const deadline = Date.now() + 60_000;
        while (!readyWhileHeld && Date.now() < deadline) {
          readyWhileHeld = readdirSync(runtimeRoot).some(
            (name) =>
              name.startsWith(".host-") && existsSync(join(runtimeRoot, name, "readiness.json")),
          );
          if (!readyWhileHeld) Atomics.wait(wait, 0, 0, 10);
        }
      },
    });
    const result = await service.reconcileAccepted(first, selectorFor(first));
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(readyWhileHeld).toBe(true);
    const payload = JSON.parse(
      await readFile(
        join(project.root, (result.active.manifest as LocalProcessResourceManifestV2).payloadPath),
        "utf8",
      ),
    ) as Readonly<Record<string, unknown>>;
    expect(Object.hasOwn(payload, "childCheckpoints")).toBe(false);
    await expect(service.stop()).resolves.toMatchObject({ ok: true, kind: "stopped" });
  }, 120_000);

  /**
   * The `envReader` handler's answer: `[KARST_S1_FROM_FILE, KARST_S1_CLASH]` as the host child
   * sees them, then the sorted `.env` names it was launched with.
   */
  const readEnvAndKey = async (
    active: Awaited<ReturnType<ProjectPgliteLifecycle["reconcileAccepted"]>>,
  ): Promise<readonly unknown[]> => {
    if (!active.ok) throw new Error(JSON.stringify(active));
    const route = nativeArtifactOf(envReader).routes.find(
      (candidate) => candidate.handler.kind === "module" && candidate.handler.export === "readEnv",
    );
    if (route === undefined) throw new Error("env reader route is missing");
    const response = await fetch(`${await endpointOf(active)}/${route.path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${(active.active.manifest as LocalProcessResourceManifestV2).token}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    const body = (await response.json()) as {
      readonly ok?: boolean;
      readonly value?: readonly (string | null)[];
    };
    expect(response.status, JSON.stringify(body)).toBe(200);
    const [fromFile, clash, names, atStart] = body.value!;
    return [fromFile, clash, (JSON.parse(names!) as string[]).sort(), atStart];
  };
  const readEnv = async (
    active: Awaited<ReturnType<ProjectPgliteLifecycle["reconcileAccepted"]>>,
  ): Promise<unknown> => (await readEnvAndKey(active)).slice(0, 3);
  /** `APP_S4_KEY` as the serving generation's module read it, then the sorted `.env` names. */
  const readAppKey = async (
    active: Awaited<ReturnType<ProjectPgliteLifecycle["reconcileAccepted"]>>,
  ): Promise<unknown> => (await readEnvAndKey(active)).slice(2).reverse();
  const hostPid = (
    active: Awaited<ReturnType<ProjectPgliteLifecycle["reconcileAccepted"]>>,
  ): number => {
    if (!active.ok) throw new Error(JSON.stringify(active));
    return (active.active.readiness as { evidence: { responder: { processId: number } } }).evidence
      .responder.processId;
  };

  it("applies a saved environment to the live host child: a fresh launch's values, no restart, each outcome", async () => {
    const VALUE_1 = "sk_test_value_1";
    const VALUE_2 = "sk_test_value_2";
    const VALUE_3 = "sk_test_value_3";
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const service = pgliteLifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!);
    const envFile = join(project.root, ".env");
    const answers: unknown[] = [];
    /** Saves `environment` as the file and applies it, as the Secrets route does. */
    const save = async (environment: Readonly<Record<string, string>>) => {
      await writeFile(
        envFile,
        Object.entries(environment)
          .map(([name, value]) => `${name}=${value}\n`)
          .join(""),
      );
      const answer = await service.applyEnvironment(environment);
      answers.push(answer);
      return answer;
    };
    // No live host child: the next launch reads the file.
    expect(await save({ APP_S4_KEY: VALUE_1 })).toEqual({
      applied: { outcome: "not-running" },
    });
    const active = await service.reconcileAccepted(envReader, selectorFor(envReader));
    const pid = hostPid(active);
    if (!active.ok) return;
    const manifest = ownLocalProcessManifest(active.active.manifest);
    expect(await readAppKey(active)).toEqual([VALUE_1, ["APP_S4_KEY"]]);
    expect(localProcessPublicEnvironment(project.root, manifest)).toEqual({});
    /** The host's server-side value of the served publication, as its next promotion carries it. */
    const serverSide = () =>
      localProcessServerSide(project.root, manifest, envReader.receipt.publicationRef);
    // A launch reports none: the served publication's is unknown.
    expect(serverSide()).toBeUndefined();
    const sides: string[] = [];
    /** The value after an apply the host took: a UUID none before it had. */
    const renewed = () => {
      const side = serverSide();
      expect(side).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
      expect(sides).not.toContain(side);
      sides.push(side!);
    };

    // A changed value and a new name. `envReader` is an ES module server, which no in-place update
    // takes: the server code starts afresh in the same process.
    expect(await save({ APP_S4_KEY: VALUE_2, APP_S4_OTHER: "x" })).toEqual({
      applied: { outcome: "generation" },
    });
    expect(await readAppKey(active)).toEqual([VALUE_2, ["APP_S4_KEY", "APP_S4_OTHER"]]);
    renewed();
    // The child already holds the file: nothing is sent, and the running app has the change.
    expect(await save({ APP_S4_KEY: VALUE_2, APP_S4_OTHER: "x" })).toMatchObject({
      applied: { outcome: "in-place" },
    });
    expect(serverSide()).toBe(sides.at(-1));

    // A name only a process start applies: nothing is sent, not even the name beside it.
    expect(
      await save({ APP_S4_KEY: VALUE_3, APP_S4_OTHER: "x", NODE_OPTIONS: "--no-warnings" }),
    ).toEqual({ applied: { outcome: "restart-required" } });
    expect(await readAppKey(active)).toEqual([VALUE_2, ["APP_S4_KEY", "APP_S4_OTHER"]]);
    expect(serverSide()).toBe(sides.at(-1));

    // An apply whose new generation cannot start answers `failed`; the app serves as before.
    const failed = await save({ APP_S4_KEY: VALUE_3, APP_S4_FAIL: "1" });
    expect(failed).toEqual({
      applied: {
        outcome: "failed",
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        reason: "activation-failed",
      },
    });
    expect(await readAppKey(active)).toEqual([VALUE_2, ["APP_S4_KEY", "APP_S4_OTHER"]]);
    expect(serverSide()).toBe(sides.at(-1));
    // The save after it goes back to the file the child last applied: no value differs from that
    // one, yet the apply is sent, and the names the failed apply sent are corrected.
    expect(await save({ APP_S4_KEY: VALUE_2, APP_S4_OTHER: "x" })).toMatchObject({
      applied: { outcome: "generation" },
    });
    expect(await readAppKey(active)).toEqual([VALUE_2, ["APP_S4_KEY", "APP_S4_OTHER"]]);
    renewed();

    // A `PUBLIC_` value: the child's public snapshot follows the apply.
    expect(await save({ APP_S4_KEY: VALUE_3, PUBLIC_S4_SITE: "Demo" })).toEqual({
      applied: { outcome: "generation" },
    });
    expect(localProcessPublicEnvironment(project.root, manifest)).toEqual({
      PUBLIC_S4_SITE: "Demo",
    });
    expect(await readAppKey(active)).toEqual([VALUE_3, ["APP_S4_KEY", "PUBLIC_S4_SITE"]]);
    renewed();

    // Every apply ran in the launched process, and a fresh launch on the file reads the same.
    expect(() => process.kill(pid, 0)).not.toThrow();
    await expect(service.inspect()).resolves.toMatchObject({ ok: true, status: "active" });
    await expect(service.stop()).resolves.toMatchObject({ ok: true });
    const relaunched = await service.reconcileAccepted(envReader, selectorFor(envReader));
    expect(hostPid(relaunched)).not.toBe(pid);
    expect(await readAppKey(relaunched)).toEqual([VALUE_3, ["APP_S4_KEY", "PUBLIC_S4_SITE"]]);
    if (relaunched.ok)
      expect(
        localProcessPublicEnvironment(
          project.root,
          ownLocalProcessManifest(relaunched.active.manifest),
        ),
      ).toEqual({ PUBLIC_S4_SITE: "Demo" });
    // No answer and no inspection holds a value.
    const reported = JSON.stringify([answers, await service.inspect()]);
    for (const value of [VALUE_1, VALUE_2, VALUE_3]) expect(reported).not.toContain(value);
    await expect(service.stop()).resolves.toMatchObject({ ok: true });
  }, 180_000);

  it("gives a host child that runs no server code the saved value, which server code added later reads", async () => {
    const VALUE = "sk_test_value_1";
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const service = pgliteLifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!);
    const opening = await service.reconcileAccepted(first, selectorFor(first));
    const pid = hostPid(opening);
    await writeFile(join(project.root, ".env"), `APP_S4_KEY=${VALUE}\n`);
    expect(await service.applyEnvironment({ APP_S4_KEY: VALUE })).toEqual({
      applied: { outcome: "no-server-code" },
    });
    // An image with no server code has no server side to renew.
    if (opening.ok)
      expect(
        localProcessServerSide(
          project.root,
          ownLocalProcessManifest(opening.active.manifest),
          first.receipt.publicationRef,
        ),
      ).toBeUndefined();
    // The first server code arrives as a successor on the same host child.
    const served = await service.reconcileAccepted(envReader, selectorFor(envReader));
    expect(hostPid(served)).toBe(pid);
    expect(await readAppKey(served)).toEqual([VALUE, ["APP_S4_KEY"]]);
    await expect(service.stop()).resolves.toMatchObject({ ok: true });
  }, 120_000);

  it("launches the karstbox profile with the environment file its Secrets commands wrote to the storage-backed folder", async () => {
    // On karstbox `/workspace` is rebuilt at each
    // start, so the file lives in the `.karst/state/secrets` folder and `<root>/.env` is not read.
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const file = projectEnvironmentFile(project, "browser-runtime");
    await writeFile(join(project.root, ".env"), "KARST_S1_FROM_FILE=from-root\n");
    const secrets = createProjectSecretsCommands({
      file,
      fileSystem: nodeProjectSecretsFileSystem,
    });
    const status = await secrets.run({ kind: "status" }, []);
    await secrets.run(
      {
        kind: "set",
        basis: status.digest,
        changes: [
          { name: "KARST_S1_FROM_FILE", value: "from-folder" },
          { name: "KARST_S1_CLASH", value: "folder clash" },
        ],
      },
      [],
    );
    const service = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      () => port!,
      { environmentPath: file.path },
    );
    expect(
      await readEnv(await service.reconcileAccepted(envReader, selectorFor(envReader))),
    ).toEqual(["from-folder", "folder clash", ["KARST_S1_CLASH", "KARST_S1_FROM_FILE"]]);
    await expect(service.stop()).resolves.toMatchObject({ ok: true });
  }, 120_000);

  it("layers the project .env over the inherited environment, reads it at each launch, and refuses a malformed line by number", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const service = pgliteLifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!);
    const envFile = join(project.root, ".env");
    vi.stubEnv("KARST_S1_CLASH", "from-shell");
    try {
      await writeFile(
        envFile,
        '# provider secrets\nKARST_S1_FROM_FILE="first value"\nKARST_S1_CLASH=from-file\n',
      );
      expect(
        await readEnv(await service.reconcileAccepted(envReader, selectorFor(envReader))),
      ).toEqual(["first value", "from-file", ["KARST_S1_CLASH", "KARST_S1_FROM_FILE"]]);
      await expect(service.stop()).resolves.toMatchObject({ ok: true });

      // A restart is a fresh launch, which reads the file as it is now.
      await writeFile(envFile, "KARST_S1_FROM_FILE=edited\n");
      // The shell's KARST_S1_CLASH reaches esm code, but it is not a `.env` name.
      expect(
        await readEnv(await service.reconcileAccepted(envReader, selectorFor(envReader))),
      ).toEqual(["edited", "from-shell", ["KARST_S1_FROM_FILE"]]);
      await expect(service.stop()).resolves.toMatchObject({ ok: true });

      const secret = "sk-s1-secret-value";
      await writeFile(envFile, `KARST_S1_FROM_FILE=ok\nexport KARST_S1_SECRET=${secret}\n`);
      const refused = await service.reconcileAccepted(envReader, selectorFor(envReader));
      expect(refused).toMatchObject({
        ok: false,
        reason: "candidate-failed",
        sourceDiagnostic: {
          code: "KST_ENV_FILE_LINE_INVALID",
          fault: "user",
          message: expect.stringContaining(`${envFile} line 2 `),
          repair: {
            id: "fix-project-env-file",
            params: { path: envFile, line: "2", reason: "invalid-name" },
          },
        },
      });
      // The failure is what activity output and inspect report; neither carries the value.
      expect(JSON.stringify(refused)).not.toContain(secret);
      expect(JSON.stringify(await service.inspect())).not.toContain(secret);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 120_000);

  it("refuses server successor bytes that differ from the signed publication digest", async () => {
    // SQLite: an interpreted server needs the project database.
    const { project, lease } = await projectFixture("sqlite");
    const [port] = await ports(1);
    const result = await sqliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      () => port!,
      {
        dependencies: {
          checkpoint: async (point, manifest) => {
            if (point !== "owner-durable-before-gate") return;
            const payload = JSON.parse(
              await readFile(join(project.root, manifest.payloadPath), "utf8"),
            ) as Record<string, unknown>;
            payload["serverSuccessorBase64"] = Buffer.from("{}\n", "utf8").toString("base64");
            await writeFile(
              join(project.root, manifest.payloadPath),
              `${JSON.stringify(payload)}\n`,
            );
          },
        },
      },
    ).reconcileAccepted(interpretedFirst, selectorFor(interpretedFirst));

    expect(result).toMatchObject({ ok: false, reason: "candidate-failed" });
    expect(result.ok ? "" : result.detail).toContain(
      "server successor bytes differ from the authenticated activation",
    );
  }, 30_000);

  it("refuses deploy artifact bytes that differ from the signed publication digest", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const result = await lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      dependencies: {
        checkpoint: async (point, manifest) => {
          if (point !== "owner-durable-before-gate") return;
          const payload = JSON.parse(
            await readFile(join(project.root, manifest.payloadPath), "utf8"),
          ) as Record<string, unknown>;
          payload["artifactBase64"] = Buffer.from("{}\n", "utf8").toString("base64");
          await writeFile(join(project.root, manifest.payloadPath), `${JSON.stringify(payload)}\n`);
        },
      },
    }).reconcileAccepted(first, selectorFor(first));

    expect(result).toMatchObject({ ok: false, reason: "candidate-failed" });
    expect(result.ok ? "" : result.detail).toContain("deploy artifact digest mismatch");
  }, 30_000);

  it("binds ProductionHostConfig.projectShapeActivationInput only from the exact store activation", async () => {
    const binding = bindingFor(first);
    const bound = await bindProductionHostActivationInput({
      activation: activationFor(first),
      candidateManifest: binding,
      processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      omitClientFiles: false,
      processModuleId: first.receipt.versionId,
      canonicalShapes: [],
      publisher: TEST_PUBLISHER,
      launch: TEST_LAUNCH,
    });
    const input = bound.activationInput;
    expect(bound.publication).toEqual(first);
    const deployed = decodeProductionDeployArtifact(
      JSON.parse(Buffer.from(bound.artifactBytes).toString("utf8")) as unknown,
    );
    expect(deployed).toEqual(bound.artifact);
    expect(await releaseImageIdOfArtifact(deployed)).toBe(bound.releaseImageId);
    // A host line against a base: a fresh host's carries every id, one that retains them none.
    const hostLine = async (hostBase: ReadonlySet<string>) =>
      bindProductionHostActivationInput({
        activation: activationFor(first),
        candidateManifest: binding,
        processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
        omitClientFiles: false,
        processModuleId: first.receipt.versionId,
        canonicalShapes: [],
        publisher: TEST_PUBLISHER,
        launch: TEST_LAUNCH,
        hostBase,
      });
    const fresh = await hostLine(new Set());
    const content = new HostContent();
    const resolved = decodeIssuerProductionDeployArtifact(
      JSON.parse(Buffer.from(fresh.artifactBytes).toString("utf8")) as unknown,
      content,
      "test-revision",
    );
    expect(resolved).toEqual(bound.artifact);
    expect(await releaseImageIdOfArtifact(resolved)).toBe(bound.releaseImageId);
    expect(fresh.releaseImageId).toBe(bound.releaseImageId);
    expect(fresh.hostIds!.size).toBe(content.retainedCount);
    const retained = await hostLine(fresh.hostIds!);
    expect(retained.hostIds).toEqual(fresh.hostIds);
    expect(retained.artifactBytes.byteLength).toBeLessThan(fresh.artifactBytes.byteLength);
    expect(
      decodeIssuerProductionDeployArtifact(
        JSON.parse(Buffer.from(retained.artifactBytes).toString("utf8")) as unknown,
        content,
        "test-revision-2",
      ),
    ).toEqual(bound.artifact);
    // A host lacking them refuses that line.
    expect(() =>
      decodeIssuerProductionDeployArtifact(
        JSON.parse(Buffer.from(retained.artifactBytes).toString("utf8")) as unknown,
        new HostContent(),
        "test-revision",
      ),
    ).toThrow(/neither inline nor retained/u);
    expect(input.acceptedSelector).toEqual(selectorFor(first));
    expect(input.tenantId).toBe(PRODUCTION_HOST_PROCESS_TENANT_ID);
    expect(input.moduleId).toBe(first.receipt.versionId);
    expect(input.shapes).toEqual([]);
    expect(input.acceptedSelector.acceptedRevisionId).toBe(first.receipt.acceptedRevisionId);
    // Accepted-history ids come from the store activation, never from ACTIVE/READY markers.
    expect(canonicalPublicationJson(input)).not.toContain("ACTIVE");
    expect(canonicalPublicationJson(input)).not.toContain("READY");
  });

  it("signs the exact prior publication into a successor activation", async () => {
    const prior = bindingFor(first);
    const bound = await bindProductionHostActivationInput({
      activation: activationFor(second),
      candidateManifest: bindingFor(second),
      processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      omitClientFiles: false,
      processModuleId: second.receipt.versionId,
      canonicalShapes: [],
      previousPublication: prior,
      previousShapes: [],
      publisher: TEST_PUBLISHER,
      launch: TEST_LAUNCH,
    });

    expect(bound.activationInput.expectedPriorActivation).toEqual({
      moduleId: prior.acceptedVersionId,
      shapes: [],
      acceptedSelector: {
        head: prior.acceptedHead,
        acceptedRevisionId: prior.acceptedRevisionId,
        acceptedRecordId: prior.acceptedRecordId,
      },
    });
    expect(bound.bootEnvelope.payload.projectShapeActivationInput).toEqual(bound.activationInput);
  });

  it("signs a server successor digest exactly when the artifact names a server NF record", async () => {
    const bindFor = async (
      publication: BoundProjectPublication,
      serverSuccessorBasis?: string | null,
    ) =>
      bindProductionHostActivationInput({
        activation: activationFor(publication),
        candidateManifest: bindingFor(publication),
        processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
        omitClientFiles: false,
        processModuleId: publication.receipt.versionId,
        canonicalShapes: [],
        publisher: TEST_PUBLISHER,
        launch: TEST_LAUNCH,
        ...(serverSuccessorBasis === undefined ? {} : { serverSuccessorBasis }),
      });
    const contentIdOf = (bytes: Uint8Array) => hashCanonicalId("b3:", bytes);
    // No record: no successor bytes and no signed digest key.
    const plain = await bindFor(first);
    expect(plain.artifact.serverRecordId).toBeUndefined();
    expect(plain.serverSuccessorBytes).toBeUndefined();
    expect(Object.hasOwn(plain.bootEnvelope.payload.publication, "serverSuccessorDigest")).toBe(
      false,
    );

    const bound = await bindFor(interpretedFirst);
    const recordId = bound.artifact.serverRecordId!;
    const issued = issuedServerRecordOf(recordId)!;
    expect(issued).toBeDefined();
    expect(bound.serverSuccessorBytes).toBeDefined();
    expect(bound.bootEnvelope.payload.publication.serverSuccessorDigest).toBe(
      contentIdOf(bound.serverSuccessorBytes!),
    );
    // A fresh host (basis null) receives the record and every unit.
    const fresh = decodeNfSuccessorV1(bound.serverSuccessorBytes!, { verify: "issuer" });
    expect(fresh).toMatchObject({
      projection: "server",
      basis: null,
      record: { id: recordId },
      binding: {
        kind: "server",
        sourceReleaseImageId: bound.releaseImageId,
        acceptedSelector: {
          acceptedRevisionId: selectorFor(interpretedFirst).acceptedRevisionId,
          acceptedRecordId: selectorFor(interpretedFirst).acceptedRecordId,
        },
      },
    });
    expect(fresh.units.map((unit) => unit.id)).toEqual(
      issued.record.units.map((row) => row.unitId).sort(),
    );
    // A host that already runs the record receives none of its units, under a different digest.
    const held = await bindFor(interpretedFirst, recordId);
    const resend = decodeNfSuccessorV1(held.serverSuccessorBytes!, { verify: "issuer" });
    expect(resend).toMatchObject({ basis: recordId, record: { id: recordId }, units: [] });
    expect(held.bootEnvelope.payload.publication.serverSuccessorDigest).toBe(
      contentIdOf(held.serverSuccessorBytes!),
    );
    expect(held.bootEnvelope.payload.publication.serverSuccessorDigest).not.toBe(
      bound.bootEnvelope.payload.publication.serverSuccessorDigest,
    );
  });

  it("binds a server NF record no issuer holds from the publication's recorded server data", async () => {
    // As after a project-service restart: only the durable publication carries the record.
    const recordId = decodeAcceptedServerArtifact(
      projectPublishedFileBytes(
        storedInterpreted.material.files.find((file) => file.role === "server-artifact")!,
      ),
      projectServerPieceSource(storedInterpreted.material.files),
    ).serverRecordId!;
    expect(issuedServerRecordOf(recordId)).toBeUndefined();
    const bound = await bindProductionHostActivationInput({
      activation: activationFor(storedInterpreted),
      candidateManifest: bindingFor(storedInterpreted),
      processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      omitClientFiles: false,
      processModuleId: storedInterpreted.receipt.versionId,
      canonicalShapes: [],
      publisher: TEST_PUBLISHER,
      launch: TEST_LAUNCH,
    });
    const message = decodeNfSuccessorV1(bound.serverSuccessorBytes!, { verify: "stored" });
    expect(message).toMatchObject({ basis: null, record: { id: recordId } });
    expect(message.units.map((unit) => unit.id)).toEqual(
      message.record.value.units.map((row) => row.unitId).sort(),
    );
    // Read once, then retained for this process's later successors.
    expect(issuedServerRecordOf(recordId)?.recordBytes).toEqual(
      projectServerDataBytes(storedInterpreted, recordId),
    );
    // A unit the storage lacks refuses KST_HISTORY_INTEGRITY_FAILED naming it; nothing is recompiled.
    const missing = message.record.value.units[0]!.unitId;
    expect(() =>
      storedServerRecordOf(recordId, (id) =>
        id === missing ? undefined : projectServerDataBytes(storedInterpreted, id),
      ),
    ).toThrow(
      expect.objectContaining({
        code: "KST_HISTORY_INTEGRITY_FAILED",
        reason: "missing-closure",
        unitId: missing,
        repair: expect.objectContaining({
          params: expect.objectContaining({ artifactId: missing }),
        }),
      }),
    );
  });

  it("stages a tenant deploy whose version root carries the interpreted server successor bound to the signed digest", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "karst-tenant-interpreted-"));
    try {
      const selector = Object.freeze({
        head: storedInterpreted.receipt.acceptedHead,
        acceptedRevisionId: storedInterpreted.receipt.acceptedRevisionId!,
        acceptedRecordId: `aprr3_b3:${"9".repeat(32)}` as const,
      });
      const keys = ed25519Generate();
      const credential = join(projectRoot, "publisher.key");
      await writeFile(credential, `${formatEd25519Key(keys.secretKey)}\n`, { mode: 0o600 });
      const output = join(projectRoot, "deploy-output");
      const abi = "module-executor-environment/2;test";
      const result = await writeProductionTenantDeployment(
        {
          tenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
          selector,
          credentialPath: credential,
          targetModuleExecutorAbi: abi,
          generation: 1,
          outputDirectory: output,
        },
        storedInterpreted,
      );
      const successor = await readFile(join(output, SERVER_SUCCESSOR_FILE));
      const receipt = JSON.parse(await readFile(join(output, "publication.json"), "utf8")) as {
        serverSuccessorDigest?: string;
      };
      expect(receipt.serverSuccessorDigest).toBe(hashCanonicalId("b3:", successor));
      const message = decodeNfSuccessorV1(successor, { verify: "stored" });
      expect(message.basis).toBeNull();
      expect(message.units.map((unit) => unit.id)).toEqual(
        message.record.value.units.map((row) => row.unitId).sort(),
      );
      const verificationKey = formatEd25519Key(keys.publicKey);
      const admit = (stage: string) =>
        tenantActivationPublisherCommand([
          "admit-stage",
          PRODUCTION_HOST_PROCESS_TENANT_ID,
          result.artifactPath,
          result.bootPath,
          join(output, "publication.json"),
          abi,
          stage,
          verificationKey,
        ]);
      const stage = join(projectRoot, "stage");
      await mkdir(stage);
      await admit(stage);
      const versionRoot = join(stage, PRODUCTION_HOST_PROCESS_TENANT_ID, result.versionId);
      expect(await readFile(join(versionRoot, SERVER_SUCCESSOR_FILE))).toEqual(successor);
      // The host's own version-local reader admits the staged record, and its successor file binds.
      const staged = ownProductionHostPublicationRecord(
        JSON.parse(await readFile(join(versionRoot, "publication.json"), "utf8")),
      );
      expect(staged.serverSuccessorDigest).toBe(receipt.serverSuccessorDigest);
      expect(() => verifyServerSuccessorDigest(staged, successor)).not.toThrow();
      // A substituted successor does not stage.
      await writeFile(
        join(output, SERVER_SUCCESSOR_FILE),
        Buffer.concat([successor, Buffer.from(" ")]),
      );
      const forged = join(projectRoot, "forged-stage");
      await mkdir(forged);
      await expect(admit(forged)).rejects.toMatchObject({
        code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
        repair: { params: { reason: "durable-identity-mismatch" } },
      });
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  }, 120_000);

  it("reactivates an interpreted server from recorded units in a process that did not prepare them", async () => {
    // SQLite: an interpreted server needs the project database.
    const { project, lease } = await projectFixture("sqlite");
    const [port] = await ports(1);
    const result = await sqliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      () => port!,
    ).reconcileAccepted(storedInterpreted, selectorFor(storedInterpreted));
    // The child installs the record and units before its serving flip; a refusal fails activation.
    expect(result.ok, JSON.stringify(result)).toBe(true);
  }, 120_000);

  it("refuses KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN secret-exclusion before activation a client file with a secret pattern on a host with a database; the prior image keeps serving", async () => {
    // The gateway serves client files to anonymous browsers; the host's image no longer carries them.
    const { project, lease } = await projectFixture("sqlite");
    const state = new MemoryProjectLifecycleStore();
    let launches = 0;
    const service = sqliteLifecycle(project, lease, state, await generationPorts(2), {
      dependencies: {
        launch: (input) => {
          launches += 1;
          return realHostProcess(input);
        },
      },
    });
    const secretRefusal = {
      ok: false,
      reason: "candidate-failed",
      sourceDiagnostic: {
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        fault: "system",
        repair: { params: { phase: "secret-exclusion", reason: "secret-pattern-detected" } },
      },
    };
    // A first activation launches no host.
    await expect(
      service.reconcileAccepted(schemaCanaryClient, selectorFor(schemaCanaryClient)),
    ).resolves.toMatchObject(secretRefusal);
    expect(launches).toBe(0);
    const opened = await service.reconcileAccepted(schemaFirst, selectorFor(schemaFirst));
    expect(opened.ok, JSON.stringify(opened)).toBe(true);
    // The live host never receives the successor and still serves (observed ready).
    await expect(
      service.reconcileAccepted(schemaCanaryClient, selectorFor(schemaCanaryClient)),
    ).resolves.toMatchObject({ ...secretRefusal, priorActiveRetained: true });
    expect(launches).toBe(1);
    expect(await state.read()).toMatchObject({
      phase: {
        kind: "active",
        active: { publication: { publicationRef: schemaFirst.receipt.publicationRef } },
      },
    });
  }, 120_000);

  it("activates a client file with a secret pattern on a host without a database: it has no anonymous perimeter", async () => {
    const { project, lease } = await projectFixture("sqlite");
    const [port] = await ports(1);
    const result = await sqliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      () => port!,
    ).reconcileAccepted(canaryClient, selectorFor(canaryClient));
    expect(result.ok, JSON.stringify(result)).toBe(true);
  }, 120_000);

  it("refuses a caller-constructed publisher before launch eligibility", async () => {
    await expect(
      bindProductionHostActivationInput({
        activation: activationFor(first),
        publisher: { kind: "production-host-activation-publisher" } as never,
        candidateManifest: bindingFor(first),
        processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
        omitClientFiles: false,
        processModuleId: first.receipt.versionId,
        canonicalShapes: [],
        launch: TEST_LAUNCH,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          component: "project-host-activation-handoff",
          reason: "missing-durable-publication",
        },
      },
    });
  });

  it("refuses a candidate-manifest mismatch before launch eligibility", async () => {
    await expect(
      bindProductionHostActivationInput({
        activation: activationFor(first),
        candidateManifest: bindingFor(second),
        processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
        omitClientFiles: false,
        processModuleId: first.receipt.versionId,
        canonicalShapes: [],
        publisher: TEST_PUBLISHER,
        launch: TEST_LAUNCH,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "candidate-manifest-mismatch" } },
    });
  });

  it("refuses tenant, module, selector, and canonical-shape mismatches", async () => {
    const binding = bindingFor(first);
    await expect(
      bindProductionHostActivationInput({
        activation: activationFor(first),
        candidateManifest: binding,
        processTenantId: "",
        omitClientFiles: false,
        processModuleId: first.receipt.versionId,
        canonicalShapes: [],
        publisher: TEST_PUBLISHER,
        launch: TEST_LAUNCH,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "activation-tenant-mismatch" } },
    });
    await expect(
      bindProductionHostActivationInput({
        activation: activationFor(first),
        candidateManifest: binding,
        processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
        omitClientFiles: false,
        processModuleId: second.receipt.versionId,
        canonicalShapes: [],
        publisher: TEST_PUBLISHER,
        launch: TEST_LAUNCH,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "activation-module-mismatch" } },
    });
    const stale = {
      ...binding,
      acceptedRevisionId: second.receipt.acceptedRevisionId!,
      acceptedRecordId: `aprr3_b3:${"e".repeat(32)}` as const,
    };
    await expect(
      bindProductionHostActivationInput({
        activation: {
          publication: first,
          selector: {
            ...selectorFor(first),
            acceptedRevisionId: second.receipt.acceptedRevisionId!,
            acceptedRecordId: stale.acceptedRecordId,
          },
        },
        candidateManifest: stale,
        processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
        omitClientFiles: false,
        processModuleId: first.receipt.versionId,
        canonicalShapes: [],
        publisher: TEST_PUBLISHER,
        launch: TEST_LAUNCH,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "record-revision-head-mismatch" } },
    });
    await expect(
      bindProductionHostActivationInput({
        activation: activationFor(first),
        candidateManifest: binding,
        processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
        omitClientFiles: false,
        processModuleId: first.receipt.versionId,
        canonicalShapes: [{ entity: "task", ordinal: 0, contentId: "catalog-spoof" }],
        publisher: TEST_PUBLISHER,
        launch: TEST_LAUNCH,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "canonical-shape-mismatch" } },
    });
  });

  // Each responder answers health with a body or readiness record the launched child never issued.
  it.each([
    {
      label: "an unknown extra health key",
      body: 'tenantId: "project-session", serving: versionId, extra: true',
      readiness: "sendReadiness({ revision: 2 })",
      detail: "server-host health response keys are invalid",
    },
    {
      label: "a spoofed tenant",
      body: 'tenantId: "spoofed-tenant", serving: versionId',
      readiness: "sendReadiness({ revision: 2 })",
      detail: "readiness returned the wrong tenant or serving version",
    },
    {
      label: "a health answer serving another version",
      body: 'tenantId: "project-session", serving: versionId + "-wrong"',
      readiness: "sendReadiness({ revision: 2 })",
      detail: "readiness returned the wrong tenant or serving version",
    },
    {
      label: "a wrong-version readiness record",
      body: 'tenantId: "project-session", serving: versionId',
      readiness: 'sendReadiness({ revision: 2, versionId: versionId + "-wrong" })',
      detail: "readiness responder differs from the launched child authority",
    },
  ])("refuses a child whose readiness carries $label", async ({ body, readiness, detail }) => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const program = String.raw`
      const { readFile } = await import("node:fs/promises"); const { createServer } = await import("node:http");
      const payload = JSON.parse(await readFile(payloadPath, "utf8"));
      const server = createServer((_request, response) => response.end(JSON.stringify({ ok: true, ${body} })));
      process.once("SIGTERM", () => server.close(() => process.exit(0)));
      server.listen(payload.port, payload.host, () => ${readiness});
    `;
    const result = await lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      dependencies: { launch: (input) => customProcess(program, input) },
    }).reconcileAccepted(first, selectorFor(first));
    expect(result).toMatchObject({ ok: false, reason: "candidate-failed" });
    expect(result.ok ? "" : result.detail).toContain(detail);
  });

  it.each(["absent", "pglite"] as const)(
    "activates a recaptured record with %s storage while the lost record is still active (#1023)",
    async (storage) => {
      // A failed durable write can leave its installed bytes and active host behind. Folder
      // capture reaccepts those bytes with the same head/revision and a new record identity.
      const { project, lease } = await projectFixture();
      const [port] = await ports(1);
      const state = new MemoryProjectLifecycleStore();
      const service = (storage === "pglite" ? pgliteLifecycle : lifecycle)(
        project,
        lease,
        state,
        () => port!,
      );
      const lost = await service.reconcileAccepted(first, selectorFor(first));
      const endpoint = await endpointOf(lost);
      if (!lost.ok) throw new Error(JSON.stringify(lost));
      const recaptured = Object.freeze({
        ...selectorFor(first),
        acceptedRecordId: `aprr3_b3:${(storage === "pglite" ? "e" : "d").repeat(32)}` as const,
      });
      const active = await service.reconcileAccepted(first, recaptured);
      expect(active, JSON.stringify(active)).toMatchObject({
        ok: true,
        kind: "active",
        active: {
          publication: { acceptedRecordId: recaptured.acceptedRecordId },
          manifest: { acceptedRecordId: recaptured.acceptedRecordId },
          readiness: { acceptedRecordId: recaptured.acceptedRecordId },
        },
      });
      if (!active.ok) throw new Error(JSON.stringify(active));
      expect(await endpointOf(active)).toBe(endpoint);
      expect(
        (active.active.readiness as { evidence: { responder: { processId: number } } }).evidence
          .responder.processId,
      ).toBe(
        (lost.active.readiness as { evidence: { responder: { processId: number } } }).evidence
          .responder.processId,
      );
      await expect(fetch(`${endpoint}/health`)).resolves.toMatchObject({ status: 200 });
      await expect(service.reconcileAccepted(first, recaptured)).resolves.toMatchObject({
        ok: true,
        kind: "idempotent",
      });
    },
    120_000,
  );

  it("does not start publication binding B under manifest A at the same VersionId", async () => {
    expect(sameVersionSecondReceipt.receipt.versionId).toBe(first.receipt.versionId);
    expect(sameVersionSecondReceipt.receipt.publicationRef).not.toBe(first.receipt.publicationRef);
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const adapter = new NodeLocalProcessAdapter({
      project,
      lease,
      publicationAt: storedPublicationAt,
      installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
      serverHostChildEntryPath,
      portForGeneration: () => port!,
    });
    const firstBinding = bindingFor(first);
    const manifest = await adapter.prepareCandidate({
      projectRoot: project.root,
      lease: Object.freeze({
        root: lease.root,
        socketPath: lease.socketPath,
        dev: lease.identity.dev,
        ino: lease.identity.ino,
        ownershipToken: lease.ownershipToken!,
      }),
      generation: 1,
      publication: firstBinding,
    });
    try {
      await expect(
        adapter.startAndProveReady(manifest, bindingFor(sameVersionSecondReceipt)),
      ).rejects.toThrow(/publication/u);
    } finally {
      await adapter.cleanupCandidate(manifest);
    }
  });

  // A browser service process can stall its own event loop past the probe's 2 s timer; one aborted probe of a
  // proved process is retried, and only repeated transport failures leave it unproved.
  it("retries an aborted health probe before reporting a proved process unproved", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const adapter = new NodeLocalProcessAdapter({
      project,
      lease,
      publicationAt: storedPublicationAt,
      installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
      serverHostChildEntryPath,
      portForGeneration: () => port!,
      readinessTimeoutMs: 60_000,
    });
    const publication = bindingFor(first);
    const manifest = await adapter.prepareCandidate({
      projectRoot: project.root,
      lease: Object.freeze({
        root: lease.root,
        socketPath: lease.socketPath,
        dev: lease.identity.dev,
        ino: lease.identity.ino,
        ownershipToken: lease.ownershipToken!,
      }),
      generation: 1,
      publication,
    });
    await adapter.startAndProveReady(manifest, publication);
    const realFetch = globalThis.fetch;
    let failures = 0;
    const failingHealth = (count: number) =>
      vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        if (
          (input instanceof Request ? input.url : String(input)).endsWith("/health") &&
          failures < count
        ) {
          failures += 1;
          return Promise.reject(
            new DOMException("The operation was aborted due to timeout", "TimeoutError"),
          );
        }
        return realFetch(input, init);
      });
    try {
      const once = failingHealth(1);
      try {
        await expect(adapter.observe(manifest)).resolves.toBe("ready");
        expect(failures).toBe(1);
      } finally {
        once.mockRestore();
      }
      failures = 0;
      const always = failingHealth(3);
      try {
        await expect(adapter.observe(manifest)).resolves.toBe("unproved");
        expect(failures).toBe(3);
      } finally {
        always.mockRestore();
      }
    } finally {
      await adapter.cleanupCandidate(manifest);
    }
  }, 120_000);

  it("does not report absence when runtime metadata was deleted under a live owned child", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const adapter = new NodeLocalProcessAdapter({
      project,
      lease,
      publicationAt: storedPublicationAt,
      installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
      serverHostChildEntryPath,
      portForGeneration: () => port!,
      readinessTimeoutMs: 60_000,
    });
    const publication = bindingFor(first);
    const manifest = await adapter.prepareCandidate({
      projectRoot: project.root,
      lease: Object.freeze({
        root: lease.root,
        socketPath: lease.socketPath,
        dev: lease.identity.dev,
        ino: lease.identity.ino,
        ownershipToken: lease.ownershipToken!,
      }),
      generation: 1,
      publication,
    });
    await adapter.startAndProveReady(manifest, publication);
    await Promise.all([
      rm(join(project.root, manifest.candidateDirectory), { recursive: true, force: true }),
      rm(join(project.root, dirname(manifest.launchOwnerPath)), { recursive: true, force: true }),
    ]);
    try {
      await expect(adapter.observe(manifest)).resolves.toBe("unproved");
      await expect(adapter.proveCompleteAbsence()).resolves.toBe(false);
    } finally {
      await adapter.cleanupCandidate(manifest);
    }
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
  }, 120_000);

  it.each(["preflight", "child bind"] as const)(
    "rebuilds the internal endpoint after a %s collision",
    async (collisionPoint) => {
      // Fresh state is required to exercise both boot boundaries; each case retains its host
      // through a successor and recovery instead of starting separate journey fixtures.
      const { project, lease } = await projectFixture();
      const [port, alternate, recoveryPort] = await ports(3);
      const state = new MemoryProjectLifecycleStore();
      const occupant = createServer((_request, response) => response.end("occupied"));
      const recoveryOccupant = createServer((_request, response) =>
        response.end("recovery occupant"),
      );
      const attempts: LocalProcessResourceManifestV2[] = [];
      const children: LaunchedLocalProcess[] = [];
      let hosts = 0;
      let collideDuringRecovery = false;
      if (collisionPoint === "preflight") await listen(occupant, port!);
      const service = lifecycle(
        project,
        lease,
        state,
        (generation) =>
          collideDuringRecovery ? recoveryPort! : generation === 1 ? port! : alternate!,
        {
          onHostProcessCreated: () => {
            hosts += 1;
          },
          dependencies: {
            launch: (input) => {
              const launched = realHostProcess(input);
              children.push(launched);
              if (collisionPoint === "child bind" && children.length === 1) {
                // The real child can exit before the parent receives its final failure row.
                const readiness = new Transform({
                  transform(chunk, _encoding, done) {
                    launched.child.kill("SIGKILL");
                    void launched.child.exit.then(() => done(null, chunk));
                  },
                });
                launched.readiness.pipe(readiness);
                return Object.freeze({ ...launched, readiness });
              }
              return launched;
            },
            checkpoint: async (point, manifest) => {
              if (point === "activation-intent") {
                attempts.push(manifest);
                if (
                  collideDuringRecovery &&
                  !recoveryOccupant.listening &&
                  manifest.endpoint.port === alternate
                ) {
                  await listen(recoveryOccupant, alternate!);
                }
                if (attempts.length > 1) {
                  await expect(
                    lstat(join(project.root, attempts[0]!.candidateDirectory)),
                  ).rejects.toMatchObject({ code: "ENOENT" });
                  await expect(
                    lstat(join(project.root, dirname(attempts[0]!.launchOwnerPath))),
                  ).rejects.toMatchObject({ code: "ENOENT" });
                }
              }
              // The parent has already released its probe, but the real child is still fenced.
              if (
                collisionPoint === "child bind" &&
                point === "owner-durable-before-gate" &&
                attempts.length === 1
              ) {
                await listen(occupant, port!);
              }
            },
          },
        },
      );
      try {
        const opened = await service.reconcileAccepted(first, selectorFor(first));
        if (!opened.ok) throw new Error(JSON.stringify(opened));
        const manifest = ownLocalProcessManifest(opened.active.manifest);
        expect(attempts).toHaveLength(2);
        expect(manifest.endpoint.port).toBe(alternate);
        expect(manifest.manifestDigest).not.toBe(attempts[0]!.manifestDigest);
        expect(manifest.generation).toBeGreaterThan(attempts[0]!.generation);
        expect(opened.active.readiness).toMatchObject({
          manifestDigest: manifest.manifestDigest,
          evidence: {
            endpoint: `http://127.0.0.1:${alternate}`,
            responder: { manifestDigest: manifest.manifestDigest },
          },
        });
        const payload = JSON.parse(
          await readFile(join(project.root, manifest.payloadPath), "utf8"),
        );
        expect(payload).toMatchObject({
          port: alternate,
          manifestDigest: manifest.manifestDigest,
          runtimeManifest: manifest,
          productionHostBootEnvelope: {
            payload: { launch: { manifestDigest: manifest.manifestDigest } },
          },
        });
        expect(await state.read()).toMatchObject({
          phase: { kind: "active", active: { manifest } },
        });
        expect(await fetch(`http://127.0.0.1:${port}`).then((response) => response.text())).toBe(
          "occupied",
        );
        const created = hosts;
        const successor = await service.reconcileAccepted(second, selectorFor(second));
        if (!successor.ok) throw new Error(JSON.stringify(successor));
        expect(ownLocalProcessManifest(successor.active.manifest).endpoint).toEqual(
          manifest.endpoint,
        );
        expect(hosts).toBe(created);
        service.settleBroadcast!(successor.active, { broadcast: true });
        // Recovery first tries the persisted endpoint. If it was taken, it must rebuild too.
        collideDuringRecovery = collisionPoint === "preflight";
        const host = children.at(-1)!;
        host.child.kill("SIGKILL");
        await host.child.exit;
        await service.recoverHostLoss!();
        const recovered = await service.readActiveRecord!();
        expect(recovered).toBeDefined();
        expect(ownLocalProcessManifest(recovered!.manifest).endpoint).toEqual({
          host: "127.0.0.1",
          port: collideDuringRecovery ? recoveryPort : alternate,
        });
        expect(recovered!.publication).toEqual(successor.active.publication);
        await expect(service.inspect()).resolves.toMatchObject({ ok: true, status: "active" });
      } finally {
        await service.stop();
        await close(occupant);
        if (recoveryOccupant.listening) await close(recoveryOccupant);
      }
    },
    120_000,
  );

  it("bounds internal bind retries and preserves the foreign listener", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const occupant = createServer((_request, response) => response.end("occupied"));
    await listen(occupant, port!);
    try {
      const state = new MemoryProjectLifecycleStore();
      let attempts = 0;
      let launches = 0;
      const service = lifecycle(project, lease, state, () => port!, {
        readinessTimeoutMs: 500,
        onHostProcessCreated: () => {
          launches += 1;
        },
        dependencies: {
          checkpoint: async (point) => {
            if (point === "activation-intent") attempts += 1;
          },
        },
      });
      const result = await service.reconcileAccepted(first, selectorFor(first));
      expect(result).toMatchObject({
        ok: false,
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        reason: "candidate-failed",
        priorActiveRetained: false,
        repair: {
          id: "report-system-fault",
          params: { phase: "transition", reason: "candidate-failed" },
        },
      });
      expect(await state.read()).toMatchObject({ phase: { kind: "stopped" } });
      expect(attempts).toBe(8);
      expect(launches).toBe(0);
      await expect(
        readdir(join(project.karstDirectory, "runtime", "application")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(fetch(`http://127.0.0.1:${port}`)).resolves.toMatchObject({ status: 200 });

      // A failed absence proof must stop retrying even when the bind failure was retryable.
      const cleanup = vi
        .spyOn(NodeLocalProcessAdapter.prototype, "cleanupCandidate")
        .mockRejectedValueOnce(new Error("injected cleanup failure"));
      try {
        await expect(service.reconcileAccepted(first, selectorFor(first))).resolves.toMatchObject({
          ok: false,
          reason: "candidate-cleanup-failed",
        });
        expect(attempts).toBe(9);
      } finally {
        cleanup.mockRestore();
      }
    } finally {
      await close(occupant);
    }
  });

  it("reports an early exit, keeps its error message when its stack fills the stderr tail, and cleans the exact attempt", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const state = new MemoryProjectLifecycleStore();
    let launches = 0;
    const service = lifecycle(project, lease, state, () => port!, {
      onHostProcessCreated: () => {
        launches += 1;
      },
      dependencies: {
        launch: (input) =>
          customProcess(
            'writeSync(2, "FIRST_LINE_MESSAGE\\n" + "    at frame\\n".repeat(1000)); process.exit(3)',
            input,
          ),
      },
      readinessTimeoutMs: 500,
    });
    const result = await service.reconcileAccepted(first, selectorFor(first));
    expect(result).toMatchObject({ ok: false, reason: "candidate-failed" });
    const detail = result.ok ? "" : result.detail;
    expect(detail).toMatch(/exited before readiness \(3\)|readiness channel (?:ended|timed out)/u);
    expect(detail).toContain("FIRST_LINE_MESSAGE");
    expect(detail.length).toBeLessThan(4_400);
    expect(await state.read()).toMatchObject({ phase: { kind: "stopped" } });
    expect(launches).toBe(1);
  });

  it("bounds readiness timeout and terminates the owned candidate", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const state = new MemoryProjectLifecycleStore();
    const service = lifecycle(project, lease, state, () => port!, {
      dependencies: { launch: (input) => customProcess("setInterval(() => {}, 1000)", input) },
      readinessTimeoutMs: 120,
      readinessPollMs: 10,
    });
    const result = await service.reconcileAccepted(first, selectorFor(first));
    expect(result).toMatchObject({ ok: false, reason: "candidate-failed" });
    expect(result.ok ? "" : result.detail).toContain("timed out");
    expect(await state.read()).toMatchObject({ phase: { kind: "stopped" } });
  });

  it("refuses fully rehashed path and resource forgeries before touching a victim directory", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const adapter = new NodeLocalProcessAdapter({
      project,
      lease,
      publicationAt: storedPublicationAt,
      installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
      portForGeneration: () => port!,
    });
    const publication = bindingFor(first);
    const manifest = await adapter.prepareCandidate({
      projectRoot: project.root,
      lease: Object.freeze({
        root: lease.root,
        socketPath: lease.socketPath,
        dev: lease.identity.dev,
        ino: lease.identity.ino,
        ownershipToken: lease.ownershipToken!,
      }),
      generation: 1,
      publication,
    });
    const victim = join(project.karstDirectory, "runtime", "application", "victim");
    const forgedResources = Object.freeze({
      ...manifest.resources,
      applicationProcess: Object.freeze({
        kind: "owned-process" as const,
        resourceId: "victim-process",
      }),
      httpSocket: Object.freeze({
        kind: "owned-loopback-socket" as const,
        resourceId: "victim-socket",
      }),
      temporaryDirectory: Object.freeze({
        kind: "owned-temporary-directory" as const,
        resourceId: "victim-temporary",
      }),
    });
    const variants = [
      Object.freeze({
        label: "candidate directory",
        directory: victim,
        value: Object.freeze({
          ...manifest,
          candidateDirectory: victim,
          payloadPath: join(victim, "publication.json"),
          pidPath: join(victim, "process.json"),
        }),
      }),
      Object.freeze({
        label: "payload name",
        directory: join(project.root, manifest.candidateDirectory),
        value: Object.freeze({
          ...manifest,
          payloadPath: join(manifest.candidateDirectory, "victim.json"),
        }),
      }),
      Object.freeze({
        label: "pid name",
        directory: join(project.root, manifest.candidateDirectory),
        value: Object.freeze({
          ...manifest,
          pidPath: join(manifest.candidateDirectory, "victim.json"),
        }),
      }),
      Object.freeze({
        label: "resource ids",
        directory: join(project.root, manifest.candidateDirectory),
        value: Object.freeze({
          ...manifest,
          ownedResourceIds: Object.freeze(
            ["victim-process", "victim-socket", "victim-temporary"].sort(),
          ),
          resources: forgedResources,
        }),
      }),
    ];

    for (const variant of variants) {
      await mkdir(variant.directory, { recursive: true });
      const sentinel = join(variant.directory, `sentinel-${variant.label.replace(" ", "-")}.txt`);
      await writeFile(sentinel, "must survive");
      const { manifestDigest: _discarded, ...withoutDigest } = variant.value;
      const forged = Object.freeze({
        ...withoutDigest,
        manifestDigest: canonicalDigest(withoutDigest),
      });
      await expect(adapter.cleanupCandidate(forged), variant.label).rejects.toThrow(
        /manifest|resources\.database/u,
      );
      await expect(readFile(sentinel, "utf8"), variant.label).resolves.toBe("must survive");
    }
  });

  it("recovers an exact orphan after its crashed parent's lifeline closes", async () => {
    const { project, lease: firstLease } = await projectFixture();
    const [port] = await ports(1);
    let launchedChild: LaunchedLocalProcess | undefined;
    const firstAdapter = new NodeLocalProcessAdapter({
      project,
      lease: firstLease,
      publicationAt: storedPublicationAt,
      installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
      portForGeneration: () => port!,
      dependencies: {
        launch: (input) => {
          launchedChild = customProcess("setInterval(() => {}, 1000)", input);
          return launchedChild;
        },
      },
      readinessTimeoutMs: 5_000,
    });
    const publication = bindingFor(first);
    const manifest = await firstAdapter.prepareCandidate({
      projectRoot: project.root,
      lease: Object.freeze({
        root: firstLease.root,
        socketPath: firstLease.socketPath,
        dev: firstLease.identity.dev,
        ino: firstLease.identity.ino,
        ownershipToken: firstLease.ownershipToken!,
      }),
      generation: 1,
      publication,
    });
    const starting = firstAdapter
      .startAndProveReady(manifest, publication)
      .catch((error: unknown) => error);
    await waitForFile(join(project.root, manifest.pidPath));
    expect(JSON.parse(await readFile(join(project.root, manifest.pidPath), "utf8"))).toMatchObject({
      revision: 1,
      token: manifest.token,
    });
    const orphanExited = launchedChild!.child.exit.then(() => undefined);
    launchedChild!.lifeline.end();
    await orphanExited;
    await firstLease.close();
    leases.splice(leases.indexOf(firstLease), 1);
    const nextLease = await acquireProjectMutationLease(project);
    leases.push(nextLease);
    const recoveryAdapter = new NodeLocalProcessAdapter({
      project,
      lease: nextLease,
      publicationAt: storedPublicationAt,
      installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
      portForGeneration: () => port!,
    });
    await recoveryAdapter.cleanupCandidate(manifest);
    await expect(recoveryAdapter.observe(manifest)).resolves.toBe("absent");
    await expect(starting).resolves.toBeInstanceOf(Error);
  });

  it("fences a spawn-before-open crash until exact durable child ownership is proved", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    let launchedChild: LaunchedLocalProcess | undefined;
    let releaseIdentity!: () => void;
    let reachedIdentity!: () => void;
    const identityHeld = new Promise<void>((resolve) => {
      releaseIdentity = resolve;
    });
    const identityReached = new Promise<void>((resolve) => {
      reachedIdentity = resolve;
    });
    const adapter = new NodeLocalProcessAdapter({
      project,
      lease,
      publicationAt: storedPublicationAt,
      installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
      portForGeneration: () => port!,
      serverHostChildEntryPath,
      dependencies: {
        launch: (input) => {
          launchedChild = realHostProcess(input);
          return launchedChild;
        },
        processIdentity: {
          ...nodeProcessIdentity,
          of: async () => {
            reachedIdentity();
            await identityHeld;
            return null;
          },
        },
      },
      readinessTimeoutMs: 60_000,
    });
    const publication = bindingFor(first);
    const manifest = await adapter.prepareCandidate({
      projectRoot: project.root,
      lease: Object.freeze({
        root: lease.root,
        socketPath: lease.socketPath,
        dev: lease.identity.dev,
        ino: lease.identity.ino,
        ownershipToken: lease.ownershipToken!,
      }),
      generation: 1,
      publication,
    });
    const starting = adapter
      .startAndProveReady(manifest, publication)
      .catch((error: unknown) => error);
    await waitUntil(() => launchedChild !== undefined);
    await waitUntilAsync(
      async () =>
        await readFile(join(project.root, manifest.launchOwnerPath)).then(
          () => true,
          () => false,
        ),
    );
    await identityReached;
    launchedChild!.gate.destroy();
    launchedChild!.credential.destroy();
    launchedChild!.readiness.destroy();
    launchedChild!.lifeline.destroy();
    await waitUntil(() => launchedChild!.child.exitState() !== undefined);
    await expect(readdir(join(project.karstDirectory, "runtime", "pglite"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(join(project.root, manifest.pidPath))).rejects.toMatchObject({
      code: "ENOENT",
    });
    releaseIdentity();
    await expect(starting).resolves.toBeInstanceOf(Error);
    await adapter.cleanupCandidate(manifest);
    await expect(adapter.observe(manifest)).resolves.toBe("absent");
  }, 120_000);

  it("refuses a launch owner whose provider pid differs from the spawned child", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const scripts = await mkdtemp(join(tmpdir(), "karst-launch-owner-idle-"));
    roots.push(scripts);
    const idleChild = join(scripts, "idle.mjs");
    // A real child that holds its channels open until the parent's lifeline ends.
    await writeFile(
      idleChild,
      [
        'import { createReadStream } from "node:fs";',
        'const lifeline = createReadStream("", { fd: 6 });',
        "lifeline.resume();",
        'lifeline.once("end", () => process.exit(0));',
        'lifeline.once("error", () => process.exit(0));',
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );
    let launchedChild: LaunchedLocalProcess | undefined;
    const adapter = new NodeLocalProcessAdapter({
      project,
      lease,
      publicationAt: storedPublicationAt,
      installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
      portForGeneration: () => port!,
      serverHostChildEntryPath,
      dependencies: {
        launch: async (input) => {
          launchedChild = realHostProcess({ ...input, childEntryPath: idleChild });
          const spawnedPid = launchedChild.child.processId!;
          // The producer runs with a provider whose self() names another process.
          const elsewhere: ProcessIdentity = {
            ...nodeProcessIdentity,
            self: () => ({ ...nodeProcessIdentity.self()!, processId: spawnedPid + 1 }),
          };
          await publishLaunchOwner(
            [
              "--project-service-child",
              input.payloadPath,
              isAbsolute(input.pidPath)
                ? input.pidPath
                : join(input.projectRoot ?? project.root, input.pidPath),
              input.token,
              input.manifestDigest,
              input.versionId,
              String(input.generation),
            ],
            elsewhere,
          );
          return launchedChild;
        },
      },
      readinessTimeoutMs: 20_000,
    });
    const publication = bindingFor(first);
    const manifest = await adapter.prepareCandidate({
      projectRoot: project.root,
      lease: Object.freeze({
        root: lease.root,
        socketPath: lease.socketPath,
        dev: lease.identity.dev,
        ino: lease.identity.ino,
        ownershipToken: lease.ownershipToken!,
      }),
      generation: 1,
      publication,
    });
    const refused = await adapter.startAndProveReady(manifest, publication).then(
      () => new Error("launch was admitted"),
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(Error);
    expect(String((refused as Error).message)).toContain("launch owner differs from spawned child");
    launchedChild!.lifeline.end();
    await waitUntil(() => launchedChild!.child.exitState() !== undefined, 20_000);
  }, 120_000);

  it("restores a prior active under the same lease and stops it under a fresh lease, with the injected provider as the only parent-side identity source", async () => {
    const calls = { self: 0, of: 0, startTime: 0, commandLine: 0 };
    const counting: ProcessIdentity = {
      self: () => {
        calls.self += 1;
        return nodeProcessIdentity.self();
      },
      of: async (pid) => {
        calls.of += 1;
        return nodeProcessIdentity.of(pid);
      },
      startTime: async (pid) => {
        calls.startTime += 1;
        return nodeProcessIdentity.startTime(pid);
      },
      commandLine: async (pid) => {
        calls.commandLine += 1;
        return nodeProcessIdentity.commandLine(pid);
      },
    };
    const dependencies = { processIdentity: counting };
    const { project, lease } = await projectFixture();
    const [activePort, candidatePort] = await ports(2);
    const state = new MemoryProjectLifecycleStore();
    const service = lifecycle(
      project,
      lease,
      state,
      (generation) => (generation === 1 ? activePort! : candidatePort!),
      { dependencies },
    );
    const active = await service.reconcileAccepted(first, selectorFor(first));
    const endpoint = await endpointOf(active);
    // Launch verification proved the spawned child's identity and command line.
    const launched = { ...calls };
    expect(launched.of).toBeGreaterThan(0);
    expect(launched.commandLine).toBeGreaterThan(0);

    const current = await state.read();
    if (current?.phase.kind !== "active") throw new Error("active fixture is missing");
    await expect(
      state.write(
        Object.freeze({
          ...current,
          generation: current.generation + 1,
          phase: Object.freeze({
            kind: "bootstrapping" as const,
            candidateGeneration: current.generation + 1,
            publication: bindingFor(second),
            previousActive: current.phase.active,
          }),
        }),
        current.generation,
      ),
    ).resolves.toBe("written");
    // Same-lease recovery re-proves the live child through the provider before restoring it.
    const restoredService = lifecycle(project, lease, state, () => activePort!, { dependencies });
    await expect(restoredService.inspect()).resolves.toMatchObject({
      ok: true,
      status: "active",
      active: { publication: { publicationRef: first.receipt.publicationRef } },
    });
    const restored = { ...calls };
    expect(restored.of).toBeGreaterThan(launched.of);
    expect(restored.commandLine).toBeGreaterThan(launched.commandLine);
    await expect(fetch(`${endpoint}/health`)).resolves.toMatchObject({ status: 200 });

    // Fresh-lease recovery proves the orphan through the provider and stops it.
    await lease.close();
    untrack(leases, lease);
    untrack(lifecycles, service);
    const nextLease = await acquireProjectMutationLease(project);
    leases.push(nextLease);
    const resumed = lifecycle(project, nextLease, state, () => candidatePort!, { dependencies });
    await expect(resumed.inspect()).resolves.toMatchObject({ ok: true, status: "stopped" });
    expect(await state.read()).toMatchObject({
      lease: { dev: nextLease.identity.dev, ino: nextLease.identity.ino },
      phase: { kind: "stopped", lastAccepted: { acceptedVersionId: first.receipt.versionId } },
    });
    expect(calls.of).toBeGreaterThan(restored.of);
    await expect(fetch(`${endpoint}/health`)).rejects.toThrow();
    // The parent never asks for its own identity; only the child publishes self().
    expect(calls.self).toBe(0);
  }, 180_000);

  it("rejects an occupied endpoint before candidate preparation", async () => {
    const { project, lease } = await projectFixture();
    const [activePort, candidatePort] = await ports(2);
    const state = new MemoryProjectLifecycleStore();
    const service = lifecycle(
      project,
      lease,
      state,
      (generation) => (generation === 1 ? activePort! : candidatePort!),
      { readinessTimeoutMs: 60_000 },
    );
    const active = await service.reconcileAccepted(first, selectorFor(first));
    const activeEndpoint = await endpointOf(active);
    const replacement = lifecycle(
      project,
      lease,
      state,
      (generation) => (generation === 1 ? activePort! : candidatePort!),
      {
        installationEpochIdentity: `b3:${"e".repeat(32)}`,
        readinessTimeoutMs: 60_000,
      },
    );
    const occupant = createServer((request, response) => {
      if (request.url === "/health") {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            ok: true,
            tenantId: "project-session",
            serving: second.receipt.versionId,
          }),
        );
        return;
      }
      response.statusCode = 404;
      response.end("missing");
    });
    await listen(occupant, candidatePort!);
    try {
      await expect(
        fetch(`http://127.0.0.1:${candidatePort}/health`).then((response) => response.json()),
      ).resolves.toMatchObject({ tenantId: "project-session", serving: second.receipt.versionId });
      const refused = await replacement.reconcileAccepted(second, selectorFor(second));
      expect(refused).toMatchObject({
        ok: false,
        reason: "candidate-failed",
        priorActiveRetained: true,
      });
      expect(refused.ok ? "" : refused.detail).toMatch(/EADDRINUSE|address already in use/);
      await expect(
        fetch(`${activeEndpoint}/health`).then((response) => response.json()),
      ).resolves.toMatchObject({ serving: first.receipt.versionId });
      expect(await state.read()).toMatchObject({
        phase: {
          kind: "active",
          active: {
            publication: {
              publicationRef: first.receipt.publicationRef,
              acceptedRecordId: selectorFor(first).acceptedRecordId,
            },
          },
        },
      });
    } finally {
      await close(occupant);
    }
  }, 120_000);

  it.each(["candidate", "launch-only"] as const)(
    "sweeps a %s orphan after failed retirement is overwritten by another persist",
    async (leftover) => {
      // Each case owns the two host incarnations needed to leave a failed predecessor behind.
      const { project, lease } = await projectFixture();
      const [oldPort, activePort] = await ports(2);
      const state = new MemoryProjectLifecycleStore();
      const original = lifecycle(project, lease, state, () => oldPort!);
      const firstResult = await original.reconcileAccepted(first, selectorFor(first));
      if (!firstResult.ok) throw new Error(JSON.stringify(firstResult));
      const predecessor = firstResult.active.manifest as LocalProcessResourceManifestV2;
      const runtimeRoot = join(project.root, ".karst/runtime/application");
      const oldCandidate = join(project.root, predecessor.candidateDirectory);
      const oldLaunch = dirname(join(project.root, predecessor.launchOwnerPath));
      // A changed installed epoch requires another host instead of a live successor.
      const changedEpoch = { installationEpochIdentity: `b3:${"7".repeat(32)}` };
      const current = lifecycle(project, lease, state, () => activePort!, changedEpoch);
      const successor = await current.reconcileAccepted(
        second,
        selectorFor(second),
        undefined,
        true,
      );
      if (!successor.ok || successor.tail === undefined) throw new Error(JSON.stringify(successor));
      const manifest = successor.active.manifest as LocalProcessResourceManifestV2;
      expect(manifest.token).not.toBe(predecessor.token);
      await successor.tail.persist();
      const stop = vi
        .spyOn(NodeLocalProcessAdapter.prototype, "stop")
        .mockImplementationOnce(async () => {
          if (leftover === "launch-only") await rm(oldCandidate, { recursive: true });
          throw new Error("injected predecessor retirement failure");
        });
      try {
        await expect(successor.tail.retire()).rejects.toThrow(
          "injected predecessor retirement failure",
        );
      } finally {
        stop.mockRestore();
      }
      const next = await current.reconcileAccepted(second, selectorFor(second), undefined, true);
      if (!next.ok || next.tail === undefined) throw new Error(JSON.stringify(next));
      await next.tail.persist();
      await next.tail.retire();
      await next.tail.waitForActivationRow();
      expect((await state.read())?.phase).toMatchObject({
        kind: "active",
        retiring: { manifest: { token: manifest.token } },
      });
      expect(await readdir(oldLaunch)).toContain("launch-owner.json");
      const unrelated = join(runtimeRoot, "keep-unrelated");
      await writeFile(unrelated, "unrelated");
      await lease.close();
      untrack(leases, lease);
      const nextLease = await acquireProjectMutationLease(project);
      leases.push(nextLease);
      const recovered = lifecycle(project, nextLease, state, () => activePort!, changedEpoch);
      if (leftover === "candidate") {
        // The child publishes its owner after spawning. Missing ownership must preserve the
        // possible live host and tell the operator how to repair only this token's resources.
        const ownerPath = join(oldLaunch, "launch-owner.json");
        const ownerBytes = await readFile(ownerPath);
        await rm(ownerPath);
        const refused = await recovered.inspect();
        expect(refused).toMatchObject({
          ok: false,
          reason: "runtime-unproved",
          detail: expect.stringContaining("Repair: stop the project service"),
        });
        if (refused.ok) throw new Error("ownerless launch was admitted");
        expect(refused.detail).toContain(predecessor.token);
        expect(refused.detail).toContain(runtimeRoot);
        expect(await readdir(oldCandidate)).toContain("publication.json");
        expect((await lstat(oldLaunch)).isDirectory()).toBe(true);
        await writeFile(ownerPath, ownerBytes);
      }
      expect(await recovered.inspect()).toMatchObject({ ok: true, status: "stopped" });
      await expect(lstat(oldCandidate)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(lstat(oldLaunch)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(fetch(`http://127.0.0.1:${oldPort}/health`)).rejects.toThrow();
      expect(await readFile(unrelated, "utf8")).toBe("unrelated");
      const reopened = await recovered.reconcileAccepted(second, selectorFor(second));
      if (!reopened.ok) throw new Error(JSON.stringify(reopened));
      const reopenedManifest = reopened.active.manifest as LocalProcessResourceManifestV2;
      expect(
        await fetch(`http://127.0.0.1:${activePort}/health`, {
          headers: { authorization: `Bearer ${reopenedManifest.token}` },
        }).then((response) => response.json()),
      ).toMatchObject({ serving: second.receipt.versionId });
      // An unproved directory name holds a later boot without stopping the retained host or
      // following the symlink; it cannot be silently treated as completed orphan cleanup.
      const unproved = join(runtimeRoot, `g-999-${"f".repeat(32)}`);
      await symlink(project.root, unproved);
      const refused = lifecycle(project, nextLease, state, () => activePort!, changedEpoch);
      expect(await refused.inspect()).toMatchObject({ ok: false, reason: "runtime-unproved" });
      expect((await lstat(unproved)).isSymbolicLink()).toBe(true);
      await rm(unproved);
      await rm(unrelated);
    },
    60_000,
  );

  it("preserves a retained host's launch candidate during same-lease recovery and removes it on stop", async () => {
    // This case needs its own live host and failed retirement before reconstructing the kernel.
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const state = new MemoryProjectLifecycleStore();
    const service = lifecycle(project, lease, state, () => port!);
    const initial = await service.reconcileAccepted(first, selectorFor(first));
    if (!initial.ok) throw new Error(JSON.stringify(initial));
    const launch = initial.active.manifest as LocalProcessResourceManifestV2;
    const candidate = join(project.root, launch.candidateDirectory);
    const launchDirectory = dirname(join(project.root, launch.launchOwnerPath));
    const payload = await readFile(join(candidate, "publication.json"));
    const owner = await readFile(join(launchDirectory, "launch-owner.json"));
    const successor = await service.reconcileAccepted(second, selectorFor(second), undefined, true);
    if (!successor.ok || successor.tail === undefined) throw new Error(JSON.stringify(successor));
    expect((successor.active.manifest as LocalProcessResourceManifestV2).token).toBe(launch.token);
    await successor.tail.persist();
    const stop = vi
      .spyOn(NodeLocalProcessAdapter.prototype, "stop")
      .mockRejectedValueOnce(new Error("injected retirement failure"));
    try {
      await expect(successor.tail.retire()).rejects.toThrow("injected retirement failure");
    } finally {
      stop.mockRestore();
    }
    const next = await service.reconcileAccepted(second, selectorFor(second), undefined, true);
    if (!next.ok || next.tail === undefined) throw new Error(JSON.stringify(next));
    await next.tail.persist();
    // The durable record now references only successor generations, while the live process
    // command and durable launch owner still name the original candidate.
    const recovered = lifecycle(project, lease, state, () => port!);
    const inspected = await recovered.inspect();
    expect(inspected, JSON.stringify(inspected)).toMatchObject({ ok: true, status: "active" });
    expect(await readFile(join(candidate, "publication.json"))).toEqual(payload);
    expect(await readFile(join(launchDirectory, "launch-owner.json"))).toEqual(owner);
    expect(
      await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { authorization: `Bearer ${launch.token}` },
      }).then((response) => response.json()),
    ).toMatchObject({ serving: second.receipt.versionId });
    expect(await recovered.stop()).toMatchObject({ ok: true, kind: "stopped" });
    await expect(lstat(candidate)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(launchDirectory)).rejects.toMatchObject({ code: "ENOENT" });
  }, 60_000);

  it("validates the retiring record for database cleanup without a history build", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const state = new MemoryProjectLifecycleStore();
    const built: string[] = [];
    const service = lifecycle(project, lease, state, () => port!, {
      publicationAt: (selector) => {
        built.push(selector.acceptedRecordId);
        return storedPublicationAt(selector);
      },
    });
    expect(await service.reconcileAccepted(first, selectorFor(first))).toMatchObject({ ok: true });
    expect(await service.reconcileAccepted(second, selectorFor(second))).toMatchObject({
      ok: true,
    });
    const current = await state.read();
    if (current?.phase.kind !== "active") throw new Error("active record is missing");
    expect(current.phase.retiring?.publication.acceptedRecordId).toBe(
      selectorFor(first).acceptedRecordId,
    );
    built.length = 0;
    await expect(
      service.withDatabaseCleanup(async (evidence) => evidence.active.publication.acceptedRecordId),
    ).resolves.toBe(selectorFor(second).acceptedRecordId);
    expect(built).toEqual([]);
  });

  it("stops a live retiring predecessor when the selected active is absent", async () => {
    const fixture = await interruptedRetirementFixture("absent");

    try {
      const inspected = await fixture.service.inspect();
      expect(inspected, JSON.stringify(inspected)).toMatchObject({ ok: true, status: "stopped" });
      await expect(fetch(`${fixture.retiringEndpoint}/health`)).rejects.toThrow();
      await expect(fetch(`http://127.0.0.1:${fixture.activePort}/health`)).rejects.toThrow();
      expect(await fixture.state.read()).toMatchObject({
        phase: { kind: "stopped", lastAccepted: { acceptedVersionId: second.receipt.versionId } },
      });
    } finally {
      await cleanupInterruptedRetirement(fixture, false);
    }
  }, 60_000);

  it("preserves a live retiring predecessor when the selected active is unproved", async () => {
    const fixture = await interruptedRetirementFixture("unproved");

    try {
      const inspected = await fixture.service.inspect();
      expect(inspected, JSON.stringify(inspected)).toMatchObject({
        ok: false,
        reason: "runtime-unproved",
      });
      expect(await fixture.state.read()).toEqual(fixture.interrupted);
      await expect(
        fetch(`${fixture.retiringEndpoint}/health`).then((response) => response.json()),
      ).resolves.toMatchObject({ serving: first.receipt.versionId });
      expect(() => process.kill(fixture.selectedPid, 0)).not.toThrow();
    } finally {
      await cleanupInterruptedRetirement(fixture, true);
    }
  }, 60_000);

  it("refuses missing, substituted, and relabeled active-record identities while retaining the live publication", async () => {
    const { project, lease } = await projectFixture();
    const [activePort, candidatePort] = await ports(2);
    const state = new UnsafeProjectLifecycleStore();
    const service = lifecycle(project, lease, state, (generation) =>
      generation === 1 ? activePort! : candidatePort!,
    );
    const active = await service.reconcileAccepted(first, selectorFor(first));
    const endpoint = await endpointOf(active);
    const current = await state.read();
    if (current?.phase.kind !== "active") throw new Error("active fixture is missing");

    for (const corruption of ["missing", "substituted"] as const) {
      const manifest = { ...current.phase.active.manifest } as Record<string, unknown>;
      if (corruption === "missing") delete manifest.acceptedRecordId;
      else manifest.acceptedRecordId = `aprr3_b3:${"f".repeat(32)}`;
      state.force(
        Object.freeze({
          ...current,
          phase: Object.freeze({
            kind: "active" as const,
            active: Object.freeze({ ...current.phase.active, manifest: Object.freeze(manifest) }),
          }),
        }) as unknown as ProjectLifecycleRecordV2,
      );
      await expect(
        lifecycle(project, lease, state, () => candidatePort!).inspect(),
        corruption,
      ).resolves.toMatchObject({
        ok: false,
        // Recovery refuses malformed retained ownership before scanning any unreferenced files.
        reason: "runtime-unproved",
      });
      await expect(fetch(`${endpoint}/health`)).resolves.toMatchObject({ status: 200 });
      state.force(current);
      await expect(service.inspect()).resolves.toMatchObject({ ok: true, status: "active" });
    }

    state.force(
      Object.freeze({
        ...current,
        generation: current.generation + 1,
        phase: Object.freeze({
          kind: "active" as const,
          active: Object.freeze({
            ...current.phase.active,
            publication: Object.freeze({
              publicationRef: second.receipt.publicationRef,
              acceptedVersionId: second.receipt.versionId,
            }),
          }),
        }),
      }),
    );
    await expect(
      lifecycle(project, lease, state, () => candidatePort!).reconcileAccepted(
        second,
        selectorFor(second),
      ),
    ).resolves.toMatchObject({
      ok: false,
      reason: "profile-evidence-invalid",
    });
    await expect(
      fetch(`${endpoint}/health`).then((response) => response.json()),
    ).resolves.toMatchObject({ serving: first.receipt.versionId });
  });

  it("serializes two structural facades under the same exact lease and store", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const state = new MemoryProjectLifecycleStore();
    const left = lifecycle(project, lease, state, () => port!);
    const right = lifecycle(project, lease, state, () => port!);
    const [leftResult, rightResult] = await Promise.all([
      left.reconcileAccepted(first, selectorFor(first)),
      right.reconcileAccepted(first, selectorFor(first)),
    ]);
    expect(leftResult.ok && rightResult.ok).toBe(true);
    if (!leftResult.ok || !rightResult.ok) return;
    expect([leftResult.kind, rightResult.kind].sort()).toEqual(["active", "idempotent"]);
    expect(await endpointOf(leftResult)).toBe(await endpointOf(rightResult));
    const entries = await readdir(join(project.karstDirectory, "runtime", "application"));
    expect(entries.filter((entry) => entry.startsWith("g-"))).toHaveLength(1);
    expect(entries.filter((entry) => entry.startsWith(".host-"))).toHaveLength(1);
  });

  it("binds schema-bearing activation shapes from published entities, not a second selector", async () => {
    expect(schemaFirst.receipt.sourceOnly).toEqual({
      server: false,
      database: false,
      schema: true,
      zero: false,
      docker: false,
    });
    const shapes = canonicalShapesForPublishedProject(schemaFirst);
    expect(shapes.map(({ entity }) => entity)).toEqual(["company", "task"]);
    expect(
      shapes.every(({ contentId }) =>
        new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`, "u").test(contentId),
      ),
    ).toBe(true);
    const bound = await bindProductionHostActivationInput({
      activation: activationFor(schemaFirst),
      candidateManifest: bindingFor(schemaFirst),
      processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      omitClientFiles: false,
      processModuleId: schemaFirst.receipt.versionId,
      canonicalShapes: shapes,
      publisher: TEST_PUBLISHER,
      launch: TEST_LAUNCH,
    });
    expect(bound.activationInput.acceptedSelector).toEqual(selectorFor(schemaFirst));
    expect(bound.activationInput.shapes).toEqual(shapes);
    expect(bound.artifact.entities).toEqual([
      {
        stmt: "entity",
        name: "company",
        fields: {
          name: { type: { kind: "string" }, unique: true },
          stage: { type: { kind: "enum", values: ["lead", "won"] }, default: "lead" },
        },
        relations: {},
      },
      {
        stmt: "entity",
        name: "task",
        fields: {
          title: { type: { kind: "string" } },
          done: { type: { kind: "boolean" }, default: false },
          note: { type: { kind: "string" }, optional: true },
          companyId: { type: { kind: "reference", entity: "company" } },
        },
        relations: {
          company: {
            kind: "relationship",
            required: true,
            sourceField: "companyId",
            target: "company",
            targetField: "id",
            unique: false,
          },
        },
      },
    ]);
    expect(canonicalPublicationJson(bound.activationInput)).not.toContain("ACTIVE");
  });

  it("signs resolved durable shape ordinals without allowing the resolver to change identities", async () => {
    const canonicalShapes = canonicalShapesForPublishedProject(schemaFirst);
    const bound = await bindProductionHostActivationInput({
      activation: activationFor(schemaFirst),
      candidateManifest: bindingFor(schemaFirst),
      processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      omitClientFiles: false,
      processModuleId: schemaFirst.receipt.versionId,
      canonicalShapes,
      resolveShapeActivationRefs: async (_entities, refs) =>
        refs.map((ref, index) =>
          Object.freeze({
            ...ref,
            ordinal: index + 4,
          }),
        ),
      publisher: TEST_PUBLISHER,
      launch: TEST_LAUNCH,
    });
    expect(bound.activationInput.shapes).toEqual(
      canonicalShapes.map((shape, index) => ({
        ...shape,
        ordinal: index + 4,
      })),
    );

    await expect(
      bindProductionHostActivationInput({
        activation: activationFor(schemaFirst),
        candidateManifest: bindingFor(schemaFirst),
        processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
        omitClientFiles: false,
        processModuleId: schemaFirst.receipt.versionId,
        canonicalShapes,
        resolveShapeActivationRefs: async (_entities, refs) =>
          refs.map((ref, index) =>
            Object.freeze({
              ...ref,
              entity: index === 0 ? `${ref.entity}Spoofed` : ref.entity,
              ordinal: index,
            }),
          ),
        publisher: TEST_PUBLISHER,
        launch: TEST_LAUNCH,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "canonical-shape-mismatch" } },
    });
  });

  it("does not open shape storage for an empty canonical roster", async () => {
    let invoked = false;
    const bound = await bindProductionHostActivationInput({
      activation: activationFor(first),
      candidateManifest: bindingFor(first),
      processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      omitClientFiles: false,
      processModuleId: first.receipt.versionId,
      canonicalShapes: [],
      resolveShapeActivationRefs: async () => {
        invoked = true;
        return [];
      },
      publisher: TEST_PUBLISHER,
      launch: TEST_LAUNCH,
    });
    expect(bound.activationInput.shapes).toEqual([]);
    expect(invoked).toBe(false);
  });
});
