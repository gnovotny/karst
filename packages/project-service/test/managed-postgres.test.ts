import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

import type { ValidatedProjectRoot } from "../src/project-root.js";
import {
  createProjectManagedPostgresLifecycle,
  FsManagedPostgresSecretStore,
  MANAGED_POSTGRES_IMAGE,
  ManagedPostgresInfrastructure,
  MemoryManagedPostgresSecretStore,
  MemoryManagedPostgresStateStore,
  nodeManagedPostgresDockerPort,
  type ManagedPostgresDockerPort,
  type ManagedPostgresObservedResource,
  type ManagedPostgresResourceManifestV1,
  type ManagedPostgresResourceV1,
} from "../src/managed-postgres.js";
import type { ProjectLocalProcessLifecycle } from "../src/local-process-lifecycle.js";

const execFileAsync = promisify(execFile);
const PASSWORD = "a".repeat(64);
const POSTGRES_ENVIRONMENT = Object.freeze([
  "POSTGRES_USER=karst",
  "POSTGRES_DB=karst",
  "POSTGRES_PASSWORD_FILE=/run/secrets/karst-postgres-password",
  "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  "GOSU_VERSION=1.19",
  "LANG=en_US.utf8",
  "PG_MAJOR=16",
  "PG_VERSION=16.14",
  "PG_SHA256=f6d077142737920858ce958ccdb75c6ee137a63b5b0853c70693d401ac7e3471",
  "DOCKER_PG_LLVM_DEPS=llvm21-dev \t\tclang21",
  "PGDATA=/var/lib/postgresql/data/pgdata",
]);

function project(root = "/project", removedData?: "retain" | "delete"): ValidatedProjectRoot {
  return Object.freeze({
    root,
    configurationPath: join(root, "karst.config.json"),
    karstDirectory: join(root, ".karst"),
    socketsDirectory: join(root, ".karst", "sockets"),
    controlSocketPath: join(root, ".karst", "sockets", "control.sock"),
    configuration: Object.freeze({
      data: Object.freeze({
        database: Object.freeze({
          kind: "postgres-managed" as const,
          ...(removedData === undefined ? {} : { removedData }),
        }),
      }),
      style: Object.freeze({ nfCandidateDiscovery: false }),
      agent: Object.freeze({
        protocols: Object.freeze(["patch"]),
      }),
    }),
  });
}

class FakeDocker implements ManagedPostgresDockerPort {
  #volumeGeneration = 0;
  readonly resources = new Map<string, ManagedPostgresObservedResource>();
  readonly volumeAnchors = new Map<string, string>();
  readonly volumeClusters = new Map<string, string>();
  readonly calls: string[] = [];
  createContainerInput: Parameters<ManagedPostgresDockerPort["createContainer"]>[0] | null = null;
  failVolumeAnchorWriteOnce = false;
  probeResult = { database: "karst", user: "karst" };

  async discover(projectRootDigest: `b3:${string}`) {
    this.calls.push(`discover:${projectRootDigest}`);
    return [...this.resources.values()].filter(
      (resource) => resource.labels["dev.karst.project-root"] === projectRootDigest,
    );
  }

  async observe(kind: "container" | "volume", name: string) {
    this.calls.push(`observe:${kind}:${name}`);
    return this.resources.get(`${kind}:${name}`) ?? null;
  }

  async createVolume(resource: ManagedPostgresResourceV1) {
    this.calls.push(`create-volume:${resource.name}`);
    this.resources.set(
      `volume:${resource.name}`,
      Object.freeze({
        kind: "volume" as const,
        dockerId: resource.name,
        name: resource.name,
        labels: resource.labels,
        driver: "local",
        scope: "local",
        optionsEmpty: true,
        mountpoint: `/var/lib/docker/volumes/${resource.name}/_data`,
        createdAt: `2026-09-06T00:00:${String(++this.#volumeGeneration).padStart(2, "0")}.000000000Z`,
        volumeShapeClosed: true,
      }),
    );
    this.volumeAnchors.delete(resource.name);
    this.volumeClusters.delete(resource.name);
  }

  async createContainer(input: Parameters<ManagedPostgresDockerPort["createContainer"]>[0]) {
    this.calls.push(`create-container:${input.resource.name}`);
    this.createContainerInput = input;
    this.resources.set(
      `container:${input.resource.name}`,
      Object.freeze({
        kind: "container" as const,
        dockerId: `container-id-${input.resource.name}`,
        name: input.resource.name,
        image: input.image,
        labels: input.resource.labels,
        mountCount: 2,
        volumeName: input.volume.name,
        volumeMountType: "volume",
        volumeMountSource: `/var/lib/docker/volumes/${input.volume.name}/_data`,
        volumeMountDriver: "local",
        volumeMountMode: "z",
        volumeMountPropagation: "",
        volumeDestination: "/var/lib/postgresql/data",
        volumeReadOnly: false,
        credentialSource: input.credentialPath,
        credentialMountType: "bind",
        credentialMountMode: "",
        credentialMountPropagation: "rprivate",
        credentialDestination: "/run/secrets/karst-postgres-password",
        credentialReadOnly: true,
        configuredMounts: Object.freeze([
          Object.freeze({
            Type: "volume",
            Source: input.volume.name,
            Target: "/var/lib/postgresql/data",
          }),
          Object.freeze({
            Type: "bind",
            Source: input.credentialPath,
            Target: "/run/secrets/karst-postgres-password",
            ReadOnly: true,
          }),
        ]),
        publishedContainerPorts: Object.freeze(["5432/tcp"]),
        publishedBindingCount: 1,
        publishedHost: "127.0.0.1",
        publishedPort: input.port,
        environment: POSTGRES_ENVIRONMENT,
        command: Object.freeze(["postgres"]),
        entrypoint: Object.freeze(["docker-entrypoint.sh"]),
        defaultHostname: true,
        domainName: "",
        containerUser: "",
        workingDirectory: "/",
        stopSignal: "SIGINT",
        healthcheckAbsent: true,
        attachStdin: false,
        attachStdout: true,
        attachStderr: true,
        tty: false,
        openStdin: false,
        stdinOnce: false,
        exposedPorts: Object.freeze(["5432/tcp"]),
        declaredVolumes: Object.freeze(["/var/lib/postgresql/data"]),
        networkMode: "bridge",
        networkAttachments: Object.freeze(["bridge"]),
        networkEndpointAuthority: Object.freeze({
          IPAMConfig: null,
          Links: null,
          Aliases: null,
          DriverOpts: null,
          GwPriority: 0,
        }),
        networkEndpointShapeClosed: true,
        networkEndpointMacAddress: input.macAddress,
        restartPolicy: "no",
        logDriver: "none",
        logOptionsEmpty: true,
        autoRemove: false,
        privileged: false,
        readOnlyRootFilesystem: false,
        hostAuthorityOverridesAbsent: true,
        resourceOverridesAbsent: true,
        running: false,
      }),
    );
  }

  async startContainer(name: string) {
    this.calls.push(`start-container:${name}`);
    const current = this.resources.get(`container:${name}`);
    if (current === undefined) throw new Error("missing fake container");
    if (current.volumeName === undefined) throw new Error("missing fake volume attachment");
    if (!this.volumeClusters.has(current.volumeName)) {
      this.volumeClusters.set(
        current.volumeName,
        `742000000000000${String(this.#volumeGeneration).padStart(3, "0")}`,
      );
    }
    this.resources.set(`container:${name}`, Object.freeze({ ...current, running: true }));
  }

  async stopAndRemoveContainer(name: string) {
    this.calls.push(`remove-container:${name}`);
    this.resources.delete(`container:${name}`);
  }

  async readVolumeAnchor(containerName: string) {
    this.calls.push(`read-volume-anchor:${containerName}`);
    const container = this.resources.get(`container:${containerName}`);
    return container?.volumeName === undefined
      ? null
      : (this.volumeAnchors.get(container.volumeName) ?? null);
  }

  async writeVolumeAnchor(containerName: string, value: string) {
    this.calls.push(`write-volume-anchor:${containerName}`);
    if (this.failVolumeAnchorWriteOnce) {
      this.failVolumeAnchorWriteOnce = false;
      throw new Error("injected volume anchor write failure");
    }
    const container = this.resources.get(`container:${containerName}`);
    if (container?.volumeName === undefined) throw new Error("missing fake anchor container");
    this.volumeAnchors.set(container.volumeName, value);
  }

  async readClusterSystemIdentifier(containerName: string) {
    this.calls.push(`read-cluster-identity:${containerName}`);
    const container = this.resources.get(`container:${containerName}`);
    return container?.volumeName === undefined
      ? null
      : (this.volumeClusters.get(container.volumeName) ?? null);
  }

  async probe(name: string) {
    this.calls.push("probe");
    const container = this.resources.get(`container:${name}`);
    if (container?.volumeName === undefined) throw new Error("missing fake probe volume");
    const systemIdentifier = this.volumeClusters.get(container.volumeName);
    if (systemIdentifier === undefined) throw new Error("missing fake cluster identity");
    return Object.freeze({ ...this.probeResult, systemIdentifier });
  }
}

function infrastructure(input: {
  readonly docker?: FakeDocker;
  readonly store?: MemoryManagedPostgresStateStore;
  readonly secretStore?: MemoryManagedPostgresSecretStore;
  readonly id?: string;
  readonly environment?: "local" | "production";
  readonly root?: string;
  readonly removedData?: "retain" | "delete";
  readonly now?: () => number;
}) {
  return new ManagedPostgresInfrastructure({
    project: project(input.root, input.removedData),
    environment: input.environment ?? "local",
    docker: input.docker ?? new FakeDocker(),
    store: input.store ?? new MemoryManagedPostgresStateStore(),
    secretStore: input.secretStore ?? new MemoryManagedPostgresSecretStore(),
    mintProjectInstanceId: () => input.id ?? "local-app:managed-test",
    mintPassword: () => PASSWORD,
    now: input.now,
    sleep: async () => undefined,
    readinessTimeoutMs: 5,
  });
}

class FakeProcessLifecycle implements ProjectLocalProcessLifecycle {
  status: "active" | "absent" = "active";

  async inspect() {
    return Object.freeze({ ok: true as const, status: this.status, generation: 7 });
  }

  async reconcileAccepted(): Promise<never> {
    throw new Error("fake process reconcile is not used");
  }

  async stop() {
    this.status = "absent";
    return Object.freeze({ ok: true as const, kind: "stopped" as const, generation: 7 });
  }

  async withDatabaseCleanup<T>(): Promise<T> {
    throw new Error("fake process database cleanup is not used");
  }

  prepareEarlyCandidate(): void {}

  discardEarlyCandidate(): void {}

  applyPreview(): never {
    throw new Error("fake process previews are not used");
  }

  previewBasis(): undefined {
    return undefined;
  }

  abortPreview(): never {
    throw new Error("fake process previews are not used");
  }

  onPreviewEnded(): void {}

  applyEnvironment(): never {
    throw new Error("fake process environment applies are not used");
  }
}

async function createTamperedLiveContainer(
  projectRoot: string,
  manifest: ManagedPostgresResourceManifestV1,
  mutation: Readonly<{
    readonly environment?: string;
    readonly command?: readonly string[];
    readonly entrypoint?: string;
    readonly containerName?: string;
    readonly volumeNoCopy?: boolean;
    readonly macAddress?: string;
    readonly ulimit?: string;
  }>,
): Promise<void> {
  const [container, volume] = manifest.resources;
  const labels = Object.entries(container.labels)
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([key, value]) => ["--label", `${key}=${value}`]);
  await execFileAsync("docker", [
    "create",
    "--name",
    mutation.containerName ?? container.name,
    ...labels,
    "--network",
    "bridge",
    "--mac-address",
    mutation.macAddress ?? manifest.endpoint.macAddress,
    "--restart",
    "no",
    "--log-driver",
    "none",
    "--workdir",
    "/",
    "--entrypoint",
    mutation.entrypoint ?? "docker-entrypoint.sh",
    "--publish",
    `127.0.0.1:${String(manifest.endpoint.port)}:5432`,
    "--mount",
    `type=volume,source=${volume.name},target=/var/lib/postgresql/data${
      mutation.volumeNoCopy === true ? ",volume-nocopy" : ""
    }`,
    "--mount",
    `type=bind,source=${join(projectRoot, manifest.credential.path)},target=/run/secrets/karst-postgres-password,readonly`,
    "--env",
    `POSTGRES_USER=${manifest.user}`,
    "--env",
    `POSTGRES_DB=${manifest.database}`,
    "--env",
    "POSTGRES_PASSWORD_FILE=/run/secrets/karst-postgres-password",
    "--env",
    "PGDATA=/var/lib/postgresql/data/pgdata",
    ...(mutation.environment === undefined ? [] : ["--env", mutation.environment]),
    ...(mutation.ulimit === undefined ? [] : ["--ulimit", mutation.ulimit]),
    manifest.image,
    ...(mutation.command ?? ["postgres"]),
  ]);
}

describe("managed Postgres project-service profile", () => {
  it("persists a non-portable project identity before creating path-independent resources", async () => {
    const store = new MemoryManagedPostgresStateStore();
    const docker = new FakeDocker();
    let stateWasDurable = false;
    let creationWasJournaled = false;
    let clusterInitializationWasJournaled = false;
    const originalCreateVolume = docker.createVolume.bind(docker);
    docker.createVolume = async (resource) => {
      stateWasDurable = (await store.read()) !== null;
      creationWasJournaled = (await store.read())?.phase === "volume-creating";
      await originalCreateVolume(resource);
    };
    const originalStartContainer = docker.startContainer.bind(docker);
    docker.startContainer = async (name) => {
      clusterInitializationWasJournaled = (await store.read())?.phase === "cluster-initializing";
      await originalStartContainer(name);
    };
    const managed = infrastructure({ store, docker });
    const readiness = await managed.startAndProveReady();
    expect(stateWasDurable).toBe(true);
    expect(creationWasJournaled).toBe(true);
    expect(clusterInitializationWasJournaled).toBe(true);
    expect(readiness.projectInstanceId).toBe("local-app:managed-test");
    expect(await store.read()).toMatchObject({ projectInstanceId: "local-app:managed-test" });
  });

  it("fails closed when identity and credential are lost while root-bound Docker resources remain", async () => {
    const store = new MemoryManagedPostgresStateStore();
    const secretStore = new MemoryManagedPostgresSecretStore();
    const docker = new FakeDocker();
    const managed = infrastructure({ store, secretStore, docker });
    await managed.startAndProveReady();
    const manifest = await managed.manifest();
    const createsBefore = docker.calls.filter((call) => call.startsWith("create-")).length;

    const replacement = infrastructure({
      store: new MemoryManagedPostgresStateStore(),
      secretStore: new MemoryManagedPostgresSecretStore(),
      docker,
      id: "local-app:must-not-be-minted",
    });
    await expect(replacement.startAndProveReady()).rejects.toThrow(
      "project identity is missing while owned resources remain",
    );
    expect(docker.calls.filter((call) => call.startsWith("create-")).length).toBe(createsBefore);
    expect(docker.resources.has(`volume:${manifest.resources[1].name}`)).toBe(true);
  });

  it("derives one exact configuration-qualified container and volume manifest without a secret", async () => {
    const store = new MemoryManagedPostgresStateStore();
    const secretStore = new MemoryManagedPostgresSecretStore();
    const docker = new FakeDocker();
    const managed = infrastructure({ store, secretStore, docker });
    const first = await managed.manifest();
    const second = await managed.manifest();
    expect(second).toEqual(first);
    expect(first.image).toBe(MANAGED_POSTGRES_IMAGE);
    expect(first.resources.map((resource) => resource.kind)).toEqual(["container", "volume"]);
    expect(
      first.resources.every(
        (resource) =>
          resource.resourceId.includes(first.projectInstanceId) &&
          resource.resourceId.includes(first.configurationDigest),
      ),
    ).toBe(true);
    expect(JSON.stringify(first)).not.toContain(PASSWORD);
    expect(JSON.stringify(await store.read())).not.toContain(PASSWORD);
    await managed.startAndProveReady();
    expect(docker.createContainerInput).not.toHaveProperty("password");
    expect(JSON.stringify(docker.createContainerInput)).not.toContain(PASSWORD);
  });

  it("owns the credential as one exact mode-0600 file and removes it by manifest digest", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-managed-secret-"));
    const path = join(root, "state", "postgres.password");
    const secretStore = new FsManagedPostgresSecretStore(path);
    const managed = new ManagedPostgresInfrastructure({
      project: project(root),
      environment: "local",
      docker: new FakeDocker(),
      store: new MemoryManagedPostgresStateStore(),
      secretStore,
      mintProjectInstanceId: () => "local-app:secret-file",
      mintPassword: () => PASSWORD,
    });
    try {
      await managed.manifest();
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect(await readFile(path, "utf8")).toBe(`${PASSWORD}\n`);
      await chmod(path, 0o644);
      await expect(secretStore.read()).rejects.toThrow("owned mode-0600 regular file");
      await chmod(path, 0o600);
      await expect(secretStore.read()).resolves.toBe(PASSWORD);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("starts Postgres and refuses readiness from another database or user", async () => {
    let now = 0;
    const docker = new FakeDocker();
    const managed = infrastructure({ docker, now: () => ++now });
    await expect(managed.startAndProveReady()).resolves.toMatchObject({
      database: "karst",
      user: "karst",
    });

    for (const probe of [
      { database: "other", user: "karst" },
      { database: "karst", user: "other" },
    ]) {
      docker.probeResult = probe;
      await expect(managed.startAndProveReady()).rejects.toThrow("readiness timed out");
    }
  });

  it("normal stop removes the container, preserves the exact volume, and restart reuses it", async () => {
    const docker = new FakeDocker();
    const store = new MemoryManagedPostgresStateStore();
    const managed = infrastructure({ docker, store });
    const manifest = await managed.manifest();
    await managed.startAndProveReady();
    const firstSystemIdentifier = (await store.read())?.clusterIdentity?.systemIdentifier;
    await managed.stop();
    expect(docker.resources.has(`container:${manifest.resources[0].name}`)).toBe(false);
    expect(docker.resources.has(`volume:${manifest.resources[1].name}`)).toBe(true);
    await managed.startAndProveReady();
    expect((await store.read())?.clusterIdentity?.systemIdentifier).toBe(firstSystemIdentifier);
    expect(docker.calls.filter((call) => call.startsWith("create-volume:"))).toHaveLength(1);
    expect(docker.calls.filter((call) => call.startsWith("create-container:"))).toHaveLength(2);
  });

  it("keeps the database identity when removedData changes", async () => {
    const docker = new FakeDocker();
    const store = new MemoryManagedPostgresStateStore();
    const secretStore = new MemoryManagedPostgresSecretStore();
    const first = infrastructure({ docker, store, secretStore });
    const manifest = await first.manifest();
    await first.startAndProveReady();
    await first.stop();
    const changed = infrastructure({ docker, store, secretStore, removedData: "delete" });
    expect(await changed.manifest()).toEqual(manifest);
    await changed.startAndProveReady();
    await changed.stop();
    expect(docker.calls.filter((call) => call.startsWith("create-volume:"))).toHaveLength(1);
  });

  it("stopping before first start neither mints identity nor creates resources", async () => {
    const store = new MemoryManagedPostgresStateStore();
    const docker = new FakeDocker();
    const managed = infrastructure({ store, docker });
    await managed.stop();
    expect(await store.read()).toBeNull();
    expect(docker.calls).toHaveLength(1);
    expect(docker.calls[0]).toMatch(/^discover:b3:/u);
  });

  it("refuses to recreate a durable volume after its recorded ownership is lost", async () => {
    const store = new MemoryManagedPostgresStateStore();
    const docker = new FakeDocker();
    const managed = infrastructure({ store, docker });
    const manifest = await managed.manifest();
    await managed.startAndProveReady();
    docker.resources.delete(`volume:${manifest.resources[1].name}`);
    await expect(managed.startAndProveReady()).rejects.toThrow("lost its durable volume");
    await expect(managed.stop()).rejects.toThrow("durable volume missing");
    expect(docker.calls.filter((call) => call.startsWith("create-volume:"))).toHaveLength(1);
  });

  it("refuses readiness and stop before touching a container whose full configuration changed", async () => {
    const mutations: readonly {
      readonly name: string;
      readonly action: "startAndProveReady" | "stop";
      readonly change: Readonly<Record<string, unknown>>;
    }[] = [
      { name: "image", action: "stop", change: { image: "postgres:latest" } },
      { name: "extra mount", action: "stop", change: { mountCount: 3 } },
      { name: "data mount", action: "stop", change: { volumeName: "foreign-volume" } },
      { name: "credential mount", action: "stop", change: { credentialReadOnly: false } },
      { name: "published binding", action: "stop", change: { publishedHost: "0.0.0.0" } },
      {
        name: "extra Zero environment",
        action: "startAndProveReady",
        change: {
          environment: Object.freeze([...POSTGRES_ENVIRONMENT, "ZERO_FAKE=1"]),
        },
      },
      {
        name: "arbitrary extra environment",
        action: "stop",
        change: {
          environment: Object.freeze([...POSTGRES_ENVIRONMENT, "UNRELATED_FAKE=1"]),
        },
      },
      {
        name: "command override",
        action: "stop",
        change: { command: Object.freeze(["postgres", "--version"]) },
      },
      {
        name: "entrypoint override",
        action: "stop",
        change: { entrypoint: Object.freeze(["/bin/sh"]) },
      },
      {
        name: "second network",
        action: "startAndProveReady",
        change: {
          networkAttachments: Object.freeze(["bridge", "foreign"]),
        },
      },
      {
        name: "bridge alias",
        action: "stop",
        change: {
          networkEndpointAuthority: Object.freeze({
            IPAMConfig: null,
            Links: null,
            Aliases: Object.freeze(["foreign"]),
            DriverOpts: null,
            GwPriority: 0,
          }),
        },
      },
      {
        name: "bridge link",
        action: "stop",
        change: {
          networkEndpointAuthority: Object.freeze({
            IPAMConfig: null,
            Links: Object.freeze(["foreign:foreign"]),
            Aliases: null,
            DriverOpts: null,
            GwPriority: 0,
          }),
        },
      },
      {
        name: "bridge driver options",
        action: "startAndProveReady",
        change: {
          networkEndpointAuthority: Object.freeze({
            IPAMConfig: null,
            Links: null,
            Aliases: null,
            DriverOpts: Object.freeze({
              "com.docker.network.endpoint.sysctls": "net.ipv4.conf.IFNAME.forwarding=1",
            }),
            GwPriority: 0,
          }),
        },
      },
      {
        name: "static bridge IPAM",
        action: "stop",
        change: {
          networkEndpointAuthority: Object.freeze({
            IPAMConfig: Object.freeze({ IPv4Address: "172.17.0.99" }),
            Links: null,
            Aliases: null,
            DriverOpts: null,
            GwPriority: 0,
          }),
        },
      },
      {
        name: "gateway priority",
        action: "stop",
        change: {
          networkEndpointAuthority: Object.freeze({
            IPAMConfig: null,
            Links: null,
            Aliases: null,
            DriverOpts: null,
            GwPriority: 1,
          }),
        },
      },
      {
        name: "unknown endpoint option",
        action: "startAndProveReady",
        change: {
          networkEndpointShapeClosed: false,
        },
      },
      {
        name: "static container MAC",
        action: "stop",
        change: {
          networkEndpointMacAddress: "02:42:ac:11:00:63",
        },
      },
      { name: "volume nocopy", action: "stop", change: {} },
      { name: "privileged mode", action: "stop", change: { privileged: true } },
      {
        name: "host authority override",
        action: "stop",
        change: { hostAuthorityOverridesAbsent: false },
      },
      { name: "resource override", action: "stop", change: { resourceOverridesAbsent: false } },
    ];
    for (const mutation of mutations) {
      const store = new MemoryManagedPostgresStateStore();
      const secretStore = new MemoryManagedPostgresSecretStore();
      const docker = new FakeDocker();
      const managed = infrastructure({
        store,
        secretStore,
        docker,
        id: `local-app:tamper-${mutation.name.toLowerCase().replaceAll(" ", "-")}`,
      });
      await managed.startAndProveReady();
      const manifest = await managed.manifest();
      const key = `container:${manifest.resources[0].name}`;
      const current = docker.resources.get(key)!;
      const change =
        mutation.name === "volume nocopy"
          ? {
              configuredMounts: Object.freeze(
                current.configuredMounts!.map((mount, index) =>
                  index === 0
                    ? Object.freeze({ ...mount, VolumeOptions: Object.freeze({ NoCopy: true }) })
                    : mount,
                ),
              ),
            }
          : mutation.change;
      docker.resources.set(key, Object.freeze({ ...current, ...change }));
      const probesBefore = docker.calls.filter((call) => call === "probe").length;
      await expect(managed[mutation.action](), mutation.name).rejects.toThrow(
        "full exact manifest",
      );
      if (mutation.action === "startAndProveReady") {
        expect(docker.calls.filter((call) => call === "probe").length, mutation.name).toBe(
          probesBefore,
        );
      }
      expect(
        docker.calls.some((call) => call.startsWith("remove-container:")),
        mutation.name,
      ).toBe(false);
      expect(await store.read(), mutation.name).not.toBeNull();
      expect(await secretStore.read(), mutation.name).toBe(PASSWORD);
    }
  });

  it("refuses renamed and duplicate project-labelled containers without partial deletion", async () => {
    const attacks = [
      {
        name: "renamed stopped",
        action: "startAndProveReady" as const,
        running: false,
        duplicate: false,
      },
      { name: "renamed running", action: "stop" as const, running: true, duplicate: false },
      { name: "duplicate labelled", action: "stop" as const, running: true, duplicate: true },
    ];
    for (const attack of attacks) {
      const store = new MemoryManagedPostgresStateStore();
      const docker = new FakeDocker();
      const managed = infrastructure({
        store,
        docker,
        id: `local-app:inventory-${attack.name.replaceAll(" ", "-")}`,
      });
      await managed.startAndProveReady();
      const manifest = await managed.manifest();
      const exactKey = `container:${manifest.resources[0].name}`;
      const exact = docker.resources.get(exactKey)!;
      const hostileName = `${manifest.resources[0].name}-${attack.duplicate ? "duplicate" : "renamed"}`;
      const hostile = Object.freeze({
        ...exact,
        dockerId: `${exact.dockerId!}-${attack.name.replaceAll(" ", "-")}`,
        name: hostileName,
        running: attack.running,
      });
      if (!attack.duplicate) docker.resources.delete(exactKey);
      docker.resources.set(`container:${hostileName}`, hostile);

      await expect(managed[attack.action](), attack.name).rejects.toThrow("Docker inventory");
      expect(
        docker.calls.some((call) => call.startsWith("remove-container:")),
        attack.name,
      ).toBe(false);
      expect(docker.resources.has(`volume:${manifest.resources[1].name}`), attack.name).toBe(true);
      expect(await store.read(), attack.name).not.toBeNull();
    }
  });

  it("refuses a recreated, marker-copied, or altered exact-name volume before database use or stop", async () => {
    for (const attack of [
      "recreated",
      "copied-marker-and-spoofable-metadata",
      "altered-anchor",
    ] as const) {
      const store = new MemoryManagedPostgresStateStore();
      const docker = new FakeDocker();
      const managed = infrastructure({ docker, store, id: `local-app:volume-${attack}` });
      await managed.startAndProveReady();
      const manifest = await managed.manifest();
      const [, volume] = manifest.resources;
      await managed.stop();
      if (attack === "recreated" || attack === "copied-marker-and-spoofable-metadata") {
        const exactAnchor = docker.volumeAnchors.get(volume.name)!;
        docker.resources.delete(`volume:${volume.name}`);
        docker.volumeAnchors.delete(volume.name);
        docker.volumeClusters.delete(volume.name);
        await docker.createVolume(volume);
        if (attack === "copied-marker-and-spoofable-metadata") {
          docker.volumeAnchors.set(volume.name, exactAnchor);
        }
      } else {
        docker.volumeAnchors.set(volume.name, "altered-volume-anchor\n");
      }
      const probesBefore = docker.calls.filter((call) => call === "probe").length;
      const startsBefore = docker.calls.filter((call) =>
        call.startsWith("start-container:"),
      ).length;
      const removalsBefore = docker.calls.filter((call) => call.startsWith("remove-")).length;

      const expected =
        attack === "altered-anchor" ? "volume identity anchor" : "volume creation identity";
      await expect(managed.startAndProveReady(), attack).rejects.toThrow(expected);
      await expect(managed.stop(), attack).rejects.toThrow(expected);
      expect(docker.calls.filter((call) => call === "probe").length, attack).toBe(probesBefore);
      expect(
        docker.calls.filter((call) => call.startsWith("start-container:")).length,
        attack,
      ).toBe(startsBefore);
      expect(docker.calls.filter((call) => call.startsWith("remove-")).length, attack).toBe(
        removalsBefore,
      );
      expect(docker.resources.has(`volume:${volume.name}`), attack).toBe(true);
      expect(await store.read(), attack).toMatchObject({ phase: "cluster-owned" });
    }
  });

  it("refuses a PostgreSQL cluster identity mismatch before use or stop", async () => {
    const docker = new FakeDocker();
    const store = new MemoryManagedPostgresStateStore();
    const managed = infrastructure({ docker, store, id: "local-app:cluster-mismatch" });
    await managed.startAndProveReady();
    const manifest = await managed.manifest();
    const volume = manifest.resources[1];
    await managed.stop();
    docker.volumeClusters.set(volume.name, "842000000000000001");
    const startsBefore = docker.calls.filter((call) => call.startsWith("start-container:")).length;
    const removalsBefore = docker.calls.filter((call) => call.startsWith("remove-")).length;

    await expect(managed.startAndProveReady()).rejects.toThrow("cluster identity");
    await expect(managed.stop()).rejects.toThrow("cluster identity");
    expect(docker.calls.filter((call) => call.startsWith("start-container:"))).toHaveLength(
      startsBefore,
    );
    expect(docker.calls.filter((call) => call.startsWith("remove-"))).toHaveLength(removalsBefore);
    expect(docker.resources.has(`volume:${volume.name}`)).toBe(true);
    expect(await store.read()).toMatchObject({ phase: "cluster-owned" });
  });

  it("recovers volume anchoring crashes without starting an unanchored database", async () => {
    {
      const docker = new FakeDocker();
      const store = new MemoryManagedPostgresStateStore();
      const replace = store.replace.bind(store);
      let failVolumeCommit = true;
      store.replace = async (state) => {
        if (failVolumeCommit && state.phase === "volume-created") {
          failVolumeCommit = false;
          throw new Error("injected volume identity state failure");
        }
        await replace(state);
      };
      const managed = infrastructure({ docker, store, id: "local-app:volume-state-crash" });
      await expect(managed.startAndProveReady()).rejects.toThrow(
        "injected volume identity state failure",
      );
      expect(await store.read()).toMatchObject({ phase: "volume-creating" });
      expect(docker.calls).not.toContain("probe");
      await expect(managed.startAndProveReady()).resolves.toMatchObject({ database: "karst" });
      expect(docker.calls.filter((call) => call.startsWith("create-volume:"))).toHaveLength(1);
    }
    {
      const docker = new FakeDocker();
      const store = new MemoryManagedPostgresStateStore();
      docker.failVolumeAnchorWriteOnce = true;
      const managed = infrastructure({ docker, store, id: "local-app:anchor-write-crash" });
      await expect(managed.startAndProveReady()).rejects.toThrow(
        "injected volume anchor write failure",
      );
      expect(await store.read()).toMatchObject({ phase: "volume-created" });
      expect(docker.calls).not.toContain("probe");
      await expect(managed.startAndProveReady()).resolves.toMatchObject({ database: "karst" });
      expect(await store.read()).toMatchObject({ phase: "cluster-owned" });
    }
    {
      const docker = new FakeDocker();
      const store = new MemoryManagedPostgresStateStore();
      const replace = store.replace.bind(store);
      let failOwnedTransition = true;
      store.replace = async (state) => {
        if (failOwnedTransition && state.phase === "volume-owned") {
          failOwnedTransition = false;
          throw new Error("injected volume-owned state failure");
        }
        await replace(state);
      };
      const managed = infrastructure({ docker, store, id: "local-app:anchor-state-crash" });
      await expect(managed.startAndProveReady()).rejects.toThrow(
        "injected volume-owned state failure",
      );
      expect(await store.read()).toMatchObject({ phase: "volume-created" });
      expect(docker.calls).not.toContain("probe");
      await expect(managed.startAndProveReady()).resolves.toMatchObject({ database: "karst" });
      expect(docker.calls.filter((call) => call.startsWith("write-volume-anchor:"))).toHaveLength(
        1,
      );
    }
    {
      const docker = new FakeDocker();
      const startContainer = docker.startContainer.bind(docker);
      docker.startContainer = async (name) => {
        await startContainer(name);
        const container = docker.resources.get(`container:${name}`)!;
        docker.volumeAnchors.set(container.volumeName!, "altered-during-startup\n");
      };
      const managed = infrastructure({ docker, id: "local-app:anchor-readiness-tamper" });
      await expect(managed.startAndProveReady()).rejects.toThrow("volume identity anchor");
      expect(docker.calls).not.toContain("probe");
    }
    {
      const docker = new FakeDocker();
      const store = new MemoryManagedPostgresStateStore();
      const replace = store.replace.bind(store);
      let failClusterCommit = true;
      store.replace = async (state) => {
        if (failClusterCommit && state.phase === "cluster-owned") {
          throw new Error("injected cluster-owned state failure");
        }
        await replace(state);
      };
      let now = 0;
      const managed = infrastructure({
        docker,
        store,
        id: "local-app:cluster-state-crash",
        now: () => ++now,
      });
      await expect(managed.startAndProveReady()).rejects.toThrow("readiness timed out");
      expect(await store.read()).toMatchObject({ phase: "cluster-initializing" });
      const manifest = await managed.manifest();
      const systemIdentifier = docker.volumeClusters.get(manifest.resources[1].name);
      const startsBefore = docker.calls.filter((call) =>
        call.startsWith("start-container:"),
      ).length;
      failClusterCommit = false;
      await expect(managed.startAndProveReady()).resolves.toMatchObject({ database: "karst" });
      expect((await store.read())?.clusterIdentity?.systemIdentifier).toBe(systemIdentifier);
      expect(docker.calls.filter((call) => call.startsWith("start-container:"))).toHaveLength(
        startsBefore,
      );
    }
  });

  it("hands a reconcile's arguments, whileActivating included, to the process lifecycle", async () => {
    let now = 0;
    const managed = infrastructure({ docker: new FakeDocker(), now: () => ++now });
    const processLifecycle = new FakeProcessLifecycle();
    const handed: unknown[][] = [];
    const reconciled = Object.freeze({ ok: true });
    processLifecycle.reconcileAccepted = (async (...args: unknown[]) => {
      handed.push(args);
      return reconciled;
    }) as never;
    const lifecycle = createProjectManagedPostgresLifecycle({
      project: project("/project-while-activating"),
      environment: "local",
      infrastructure: managed,
      processLifecycle,
      lease: null as never,
      publicationAt: null as never,
      portForGeneration: () => 31_004,
    });
    const whileActivating = () => undefined;
    await expect(
      lifecycle.reconcileAccepted(null as never, null as never, undefined, true, whileActivating),
    ).resolves.toBe(reconciled);
    expect(handed).toEqual([[null, null, undefined, true, whileActivating]]);
  });

  it("stops the started container when reconcile fails to prove readiness and no generation is active", async () => {
    const root = "/project-failed-readiness";
    const docker = new FakeDocker();
    docker.probeResult = { ...docker.probeResult, database: "other" };
    const managed = infrastructure({ docker, root, id: "local-app:failed-readiness" });
    const manifest = await managed.manifest();
    const processLifecycle = new FakeProcessLifecycle();
    const lifecycle = createProjectManagedPostgresLifecycle({
      project: project(root),
      environment: "local",
      infrastructure: managed,
      processLifecycle,
      lease: null as never,
      publicationAt: null as never,
      portForGeneration: () => 31_003,
    });
    const receipt = null as never;
    const selector = null as never;

    await expect(lifecycle.reconcileAccepted(receipt, selector)).rejects.toThrow(
      "readiness timed out",
    );
    expect(docker.resources.has(`container:${manifest.resources[0].name}`)).toBe(true);

    processLifecycle.status = "absent";
    await expect(lifecycle.reconcileAccepted(receipt, selector)).rejects.toThrow(
      "readiness timed out",
    );
    expect(docker.resources.has(`container:${manifest.resources[0].name}`)).toBe(false);
    expect(docker.resources.has(`volume:${manifest.resources[1].name}`)).toBe(true);
  });

  it.runIf(process.env.DOCKER_PROOFS === "1")(
    "accepts absent Docker ulimits and refuses explicit overrides",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "karst-managed-ulimits-"));
      const managed = new ManagedPostgresInfrastructure({
        project: project(root),
        environment: "local",
      });
      const manifest = await managed.manifest();
      const [container, volume] = manifest.resources;
      try {
        await nodeManagedPostgresDockerPort.createVolume(volume);
        for (const ulimit of [undefined, "nofile=1024:2048"]) {
          await createTamperedLiveContainer(root, manifest, { ulimit });
          try {
            const observed = await nodeManagedPostgresDockerPort.observe(
              "container",
              container.name,
            );
            expect(observed?.hostAuthorityOverridesAbsent).toBe(ulimit === undefined);
          } finally {
            await nodeManagedPostgresDockerPort.stopAndRemoveContainer(container.name);
          }
        }
      } finally {
        await execFileAsync("docker", ["volume", "rm", volume.name]);
        await rm(root, { recursive: true, force: true });
      }
    },
    15_000,
  );

  it.runIf(process.env.DOCKER_PROOFS === "1")(
    "reopens one real Postgres 16 volume",
    async () => {
      for (const environment of ["local"] as const) {
        const root = await mkdtemp(join(tmpdir(), `karst-managed-${environment}-`));
        const managed = new ManagedPostgresInfrastructure({ project: project(root), environment });
        let created: ManagedPostgresResourceManifestV1 | undefined;
        try {
          await managed.startAndProveReady();
          const manifest = await managed.manifest();
          created = manifest;
          const credential = await readFile(join(root, manifest.credential.path), "utf8");
          const credentialStat = await stat(join(root, manifest.credential.path));
          expect(credentialStat.mode & 0o777).toBe(0o600);
          const inspected = await execFileAsync(
            "docker",
            ["container", "inspect", manifest.resources[0].name],
            {
              encoding: "utf8",
            },
          );
          expect(inspected.stdout).not.toContain(credential.trim());
          expect(inspected.stdout).not.toContain("POSTGRES_PASSWORD=");
          await execFileAsync("docker", [
            "exec",
            manifest.resources[0].name,
            "psql",
            "-X",
            "-v",
            "ON_ERROR_STOP=1",
            "-U",
            "karst",
            "-d",
            "karst",
            "-c",
            "create table if not exists public.t9_persistence(value integer not null); " +
              "insert into public.t9_persistence(value) values (9)",
          ]);
          const initialSystemIdentifier = (
            await execFileAsync(
              "docker",
              [
                "exec",
                manifest.resources[0].name,
                "psql",
                "-X",
                "-U",
                "karst",
                "-d",
                "karst",
                "-At",
                "-c",
                "select system_identifier from pg_catalog.pg_control_system()",
              ],
              { encoding: "utf8" },
            )
          ).stdout.trim();
          await managed.stop();
          if (environment === "local") {
            for (const mutation of [
              { name: "extra Zero environment", environment: "ZERO_FAKE=1" },
              { name: "arbitrary extra environment", environment: "UNRELATED_FAKE=1" },
              { name: "command override", command: ["postgres", "--version"] as const },
              { name: "entrypoint override", entrypoint: "/bin/sh" },
              { name: "volume nocopy", volumeNoCopy: true },
              { name: "second network", secondNetwork: true },
              { name: "static MAC", macAddress: "02:42:ac:11:00:63" },
              { name: "gateway priority", reconnectNetwork: ["--gw-priority", "1"] as const },
              {
                name: "bridge endpoint sysctls",
                reconnectNetwork: [
                  "--driver-opt",
                  "com.docker.network.endpoint.sysctls=net.ipv4.conf.IFNAME.forwarding=1",
                ] as const,
              },
            ]) {
              const networkName = `${manifest.resources[0].name}-extra`;
              try {
                await createTamperedLiveContainer(root, manifest, mutation);
                if (mutation.secondNetwork === true) {
                  await execFileAsync("docker", ["network", "create", networkName]);
                  await execFileAsync("docker", [
                    "network",
                    "connect",
                    networkName,
                    manifest.resources[0].name,
                  ]);
                }
                if (mutation.reconnectNetwork !== undefined) {
                  await execFileAsync("docker", [
                    "network",
                    "disconnect",
                    "bridge",
                    manifest.resources[0].name,
                  ]);
                  await execFileAsync("docker", [
                    "network",
                    "connect",
                    ...mutation.reconnectNetwork,
                    "bridge",
                    manifest.resources[0].name,
                  ]);
                }
                await expect(managed.startAndProveReady(), mutation.name).rejects.toThrow(
                  "full exact manifest",
                );
                await expect(managed.stop(), mutation.name).rejects.toThrow("full exact manifest");
                await expect(
                  execFileAsync("docker", ["container", "inspect", manifest.resources[0].name]),
                ).resolves.toBeDefined();
              } finally {
                await execFileAsync("docker", ["rm", "--force", manifest.resources[0].name]).catch(
                  () => undefined,
                );
                await execFileAsync("docker", ["network", "rm", networkName]).catch(
                  () => undefined,
                );
              }
            }

            const renamedStopped = `${manifest.resources[0].name}-stopped`;
            try {
              await createTamperedLiveContainer(root, manifest, {});
              await execFileAsync("docker", ["rename", manifest.resources[0].name, renamedStopped]);
              await expect(managed.startAndProveReady()).rejects.toThrow("Docker inventory");
              await expect(managed.stop()).rejects.toThrow("Docker inventory");
              await expect(
                execFileAsync("docker", ["container", "inspect", renamedStopped]),
              ).resolves.toBeDefined();
            } finally {
              await execFileAsync("docker", ["rm", "--force", renamedStopped]).catch(
                () => undefined,
              );
            }

            const renamedRunning = `${manifest.resources[0].name}-running`;
            try {
              await managed.startAndProveReady();
              await execFileAsync("docker", ["rename", manifest.resources[0].name, renamedRunning]);
              await expect(managed.startAndProveReady()).rejects.toThrow("Docker inventory");
              await expect(managed.stop()).rejects.toThrow("Docker inventory");
              await expect(
                execFileAsync("docker", ["container", "inspect", renamedRunning]),
              ).resolves.toBeDefined();
            } finally {
              await execFileAsync("docker", ["rm", "--force", renamedRunning]).catch(
                () => undefined,
              );
            }

            const duplicate = `${manifest.resources[0].name}-duplicate`;
            try {
              await managed.startAndProveReady();
              await createTamperedLiveContainer(root, manifest, { containerName: duplicate });
              await expect(managed.startAndProveReady()).rejects.toThrow("Docker inventory");
              await expect(managed.stop()).rejects.toThrow("Docker inventory");
              await expect(
                execFileAsync("docker", ["container", "inspect", manifest.resources[0].name]),
              ).resolves.toBeDefined();
              await expect(
                execFileAsync("docker", ["container", "inspect", duplicate]),
              ).resolves.toBeDefined();
            } finally {
              await execFileAsync("docker", ["rm", "--force", duplicate]).catch(() => undefined);
            }

            const replacementRoot = await mkdtemp(join(tmpdir(), "karst-managed-replacement-"));
            const replacement = new ManagedPostgresInfrastructure({
              project: project(replacementRoot),
              environment: "local",
            });
            let replacementManifest: ManagedPostgresResourceManifestV1 | undefined;
            let replacementAnchorDirectory: string | undefined;
            try {
              await replacement.startAndProveReady();
              replacementManifest = await replacement.manifest();
              await execFileAsync("docker", [
                "exec",
                replacementManifest.resources[0].name,
                "psql",
                "-X",
                "-v",
                "ON_ERROR_STOP=1",
                "-U",
                "karst",
                "-d",
                "karst",
                "-c",
                "create table public.must_not_disappear(value integer not null); " +
                  "insert into public.must_not_disappear(value) values (42)",
              ]);
              replacementAnchorDirectory = await mkdtemp(
                join(tmpdir(), "karst-managed-anchor-copy-"),
              );
              const replacementAnchorPath = join(replacementAnchorDirectory, "anchor");
              await execFileAsync("docker", [
                "cp",
                `${replacementManifest.resources[0].name}:/var/lib/postgresql/data/.karst-volume-anchor-v1`,
                replacementAnchorPath,
              ]);
              await replacement.stop();
              const replacementVolume = replacementManifest.resources[1];
              await execFileAsync("docker", ["volume", "rm", replacementVolume.name]);
              const volumeLabels = Object.entries(replacementVolume.labels)
                .sort(([left], [right]) => left.localeCompare(right))
                .flatMap(([key, value]) => ["--label", `${key}=${value}`]);
              await execFileAsync("docker", [
                "volume",
                "create",
                ...volumeLabels,
                replacementVolume.name,
              ]);
              await createTamperedLiveContainer(replacementRoot, replacementManifest, {});
              await execFileAsync("docker", [
                "cp",
                replacementAnchorPath,
                `${replacementManifest.resources[0].name}:/var/lib/postgresql/data/.karst-volume-anchor-v1`,
              ]);

              await expect(replacement.startAndProveReady()).rejects.toThrow(
                "volume creation identity",
              );
              await expect(replacement.stop()).rejects.toThrow("volume creation identity");
              const replacementContainerState = await execFileAsync(
                "docker",
                [
                  "container",
                  "inspect",
                  replacementManifest.resources[0].name,
                  "--format",
                  "{{.State.Status}}",
                ],
                { encoding: "utf8" },
              );
              expect(replacementContainerState.stdout.trim()).toBe("created");
              await expect(
                execFileAsync("docker", ["volume", "inspect", replacementVolume.name]),
              ).resolves.toBeDefined();
            } finally {
              if (replacementManifest !== undefined) {
                await execFileAsync("docker", [
                  "rm",
                  "--force",
                  replacementManifest.resources[0].name,
                ]).catch(() => undefined);
                await execFileAsync("docker", [
                  "volume",
                  "rm",
                  replacementManifest.resources[1].name,
                ]).catch(() => undefined);
              }
              if (replacementAnchorDirectory !== undefined) {
                await rm(replacementAnchorDirectory, { recursive: true, force: true });
              }
              await rm(replacementRoot, { recursive: true, force: true });
            }
          }
          await managed.startAndProveReady();
          const result = await execFileAsync(
            "docker",
            [
              "exec",
              manifest.resources[0].name,
              "psql",
              "-X",
              "-U",
              "karst",
              "-d",
              "karst",
              "-At",
              "-c",
              "select count(*) from public.t9_persistence where value = 9",
            ],
            { encoding: "utf8" },
          );
          expect(result.stdout.trim()).toBe("1");
          const reopenedSystemIdentifier = (
            await execFileAsync(
              "docker",
              [
                "exec",
                manifest.resources[0].name,
                "psql",
                "-X",
                "-U",
                "karst",
                "-d",
                "karst",
                "-At",
                "-c",
                "select system_identifier from pg_catalog.pg_control_system()",
              ],
              { encoding: "utf8" },
            )
          ).stdout.trim();
          expect(reopenedSystemIdentifier).toBe(initialSystemIdentifier);
        } finally {
          if (created !== undefined) {
            await execFileAsync("docker", ["rm", "--force", created.resources[0].name]).catch(
              () => undefined,
            );
            await execFileAsync("docker", ["volume", "rm", created.resources[1].name]).catch(
              () => undefined,
            );
          }
          await rm(root, { recursive: true, force: true });
        }
      }
    },
    120_000,
  );
});
