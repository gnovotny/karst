#!/usr/bin/env node
import { constants, realpathSync } from "node:fs";
import { mkdir, open, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  ActivationLockUnavailableError,
  type ActivationLock,
  type ProcessIdentity,
} from "@karst/os";
import { nodeActivationLock, nodeOwnedDirectory, nodeProcessIdentity } from "@karst/os/node";
import { isCanonicalId, randomToken } from "@karst/crypto";
import {
  FsArtifactStore,
  openArtifactDirectory,
  readArtifactRegularFile,
} from "@karst/app-host/artifact-store";
import {
  ownedFileIdentity,
  removeOwnedEntry,
  type OwnedFileIdentity,
} from "@karst/app-host/owned-filesystem";
import { admitPreviewArtifact } from "@karst/app-host/publication";
import {
  decodeProductionDeployArtifact,
  productionDeployArtifactDigest,
} from "@karst/app-host/production-deploy-artifact";
import {
  productionHostBootFromProof,
  SERVER_SUCCESSOR_FILE,
  verifyProductionHostBootEnvelope,
  verifyServerSuccessorDigest,
} from "@karst/app-host/production-host-boot";
import { requireProductionActivationInputForArtifact } from "@karst/app-host/shape-activation";
import { publishProductionTenantDeployment } from "./tenant-activation-publisher.js";
import {
  productionHostActivationFault,
  type ProductionHostActivationFaultReason,
} from "./production-host-activation.js";
import type { ProjectPublicationActivationSelector } from "./publication-store.js";

function exactRecord(
  value: unknown,
  keys: readonly string[],
  message: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw productionHostActivationFault("malformed-activation-shape", message);
  }
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw productionHostActivationFault("malformed-activation-shape", message);
  }
  return record;
}

function exactSelector(value: unknown): ProjectPublicationActivationSelector {
  const selector = exactRecord(
    value,
    ["acceptedRecordId", "acceptedRevisionId", "head"],
    "selector has wrong exact shape",
  );
  const head = exactRecord(
    selector.head,
    ["sessionId", "walEpoch", "seq", "projectId"],
    "selector head is invalid",
  );
  if (
    typeof head.sessionId !== "string" ||
    head.sessionId.length === 0 ||
    typeof head.walEpoch !== "string" ||
    head.walEpoch.length === 0 ||
    !Number.isSafeInteger(head.seq) ||
    (head.seq as number) < 0 ||
    typeof head.projectId !== "string" ||
    head.projectId.length === 0 ||
    !isCanonicalId("npr2_b3:", head.projectId) ||
    !isCanonicalId("apr2_b3:", selector.acceptedRevisionId) ||
    !isCanonicalId("aprr3_b3:", selector.acceptedRecordId)
  ) {
    throw productionHostActivationFault(
      "malformed-activation-shape",
      "selector has invalid exact members",
    );
  }
  return Object.freeze({
    head: Object.freeze({
      sessionId: head.sessionId,
      walEpoch: head.walEpoch,
      seq: head.seq as number,
      projectId: head.projectId as ProjectPublicationActivationSelector["head"]["projectId"],
    }),
    acceptedRevisionId: selector.acceptedRevisionId,
    acceptedRecordId: selector.acceptedRecordId,
  });
}

async function jsonFile(
  path: string,
  reason: ProductionHostActivationFaultReason,
  label: string,
): Promise<unknown> {
  let raw: string;
  try {
    raw = await readArtifactRegularFile(path, "utf8");
  } catch {
    throw productionHostActivationFault(reason, `${label} is unreadable`);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw productionHostActivationFault(reason, `${label} is malformed JSON`);
  }
}

function verifiedBoot(value: unknown, key: string) {
  return productionHostBootFromProof(verifyProductionHostBootEnvelope(value, key));
}

async function writeFile(
  path: string,
  bytes: string | Uint8Array,
  _options: { flag: "wx"; mode: number },
): Promise<void> {
  const parent = await openArtifactDirectory(dirname(path));
  try {
    const file = await nodeOwnedDirectory.open(
      parent,
      basename(path),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await parent.sync();
  } finally {
    await parent.close();
  }
}

async function publish(args: readonly string[]): Promise<void> {
  if (args.length !== 7) {
    throw productionHostActivationFault(
      "malformed-activation-shape",
      "tenant publisher requires project root, tenant, selector, credential, executor ABI, generation and output",
    );
  }
  const selector = exactSelector(
    await jsonFile(args[2], "malformed-activation-shape", "activation selector"),
  );
  const result = await publishProductionTenantDeployment({
    projectRoot: args[0],
    tenantId: args[1],
    selector,
    credentialPath: args[3],
    targetModuleExecutorAbi: args[4],
    generation: Number(args[5]),
    outputDirectory: args[6],
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

async function bootCommand(
  command: "write-expected" | "next-generation",
  args: readonly string[],
): Promise<void> {
  if (
    (command === "write-expected" && args.length !== 3) ||
    (command === "next-generation" && args.length !== 2)
  ) {
    throw productionHostActivationFault(
      "malformed-activation-shape",
      `${command} arguments are invalid`,
    );
  }
  const boot = verifiedBoot(
    await jsonFile(args[0], "malformed-activation-shape", "BOOT record"),
    args[1],
  );
  if (command === "next-generation") {
    process.stdout.write(String(boot.launch.generation + 1));
    return;
  }
  await writeFile(
    args[2],
    `${JSON.stringify({
      revision: 2,
      tenantId: boot.activationInput.tenantId,
      versionId: boot.activationInput.moduleId,
      token: boot.launch.token,
      generation: boot.launch.generation,
      releaseImageId: boot.publication.releaseImageId,
      activationDigest: boot.activationDigest,
    })}\n`,
    { flag: "wx", mode: 0o600 },
  );
}

async function compareBoot(args: readonly string[]): Promise<void> {
  if (args.length !== 3)
    throw productionHostActivationFault(
      "malformed-activation-shape",
      "compare-boot arguments are invalid",
    );
  const prior = verifiedBoot(
    await jsonFile(args[0], "malformed-activation-shape", "prior BOOT record"),
    args[2],
  );
  const candidate = verifiedBoot(
    await jsonFile(args[1], "malformed-activation-shape", "candidate BOOT record"),
    args[2],
  );
  if (
    JSON.stringify(prior.activationInput) !== JSON.stringify(candidate.activationInput) ||
    JSON.stringify(prior.publication) !== JSON.stringify(candidate.publication)
  ) {
    throw productionHostActivationFault(
      "durable-identity-mismatch",
      "same-version publication differs from immutable active identity",
    );
  }
}

async function admitStage(args: readonly string[]): Promise<void> {
  if (args.length !== 7)
    throw productionHostActivationFault(
      "malformed-activation-shape",
      "admit-stage arguments are invalid",
    );
  const [tenantId, artifactPath, bootPath, receiptPath, targetAbi, stageRoot, verificationKey] =
    args;
  let artifactBytes: Buffer;
  try {
    artifactBytes = (await readArtifactRegularFile(artifactPath)) as Buffer;
  } catch {
    throw productionHostActivationFault(
      "durable-identity-mismatch",
      "deploy artifact is unreadable",
    );
  }
  let artifactJson: unknown;
  try {
    artifactJson = JSON.parse(artifactBytes.toString("utf8")) as unknown;
  } catch {
    throw productionHostActivationFault(
      "durable-identity-mismatch",
      "deploy artifact is malformed JSON",
    );
  }
  const artifact = decodeProductionDeployArtifact(artifactJson);
  if (artifact.tenantId !== tenantId) {
    throw productionHostActivationFault(
      "activation-tenant-mismatch",
      "deploy artifact tenant differs from publication target",
    );
  }
  const failures = admitPreviewArtifact(artifact);
  if (failures.length !== 0) {
    throw productionHostActivationFault(
      "durable-identity-mismatch",
      `deploy artifact admission refused (${failures[0]?.code ?? "unknown"})`,
    );
  }
  if ((artifact.entities?.length ?? 0) !== 0) {
    throw productionHostActivationFault(
      "schema-bearing-shape",
      "schema-bearing tenant activation requires isolated candidate resources",
    );
  }
  const envelope = await jsonFile(bootPath, "malformed-activation-shape", "BOOT record");
  const boot = verifiedBoot(envelope, verificationKey);
  requireProductionActivationInputForArtifact(
    artifact.tenantId,
    artifact.v,
    boot.activationInput,
    artifact.entities ?? [],
  );
  const receiptValue = await jsonFile(
    receiptPath,
    "durable-identity-mismatch",
    "publisher receipt",
  );
  const successorDigest = boot.publication.serverSuccessorDigest;
  const receipt = exactRecord(
    receiptValue,
    [
      "revision",
      "versionId",
      "publicationRef",
      "publicationDigest",
      "artifactDigest",
      "releaseImageId",
      ...(successorDigest === undefined ? [] : ["serverSuccessorDigest"]),
    ],
    "publisher receipt has wrong exact shape",
  );
  // The digest of the exact bytes read: the publisher signed these bytes, not a re-encoding.
  const artifactDigest = productionDeployArtifactDigest(artifactBytes);
  if (
    receipt.revision !== 2 ||
    receipt.versionId !== artifact.v ||
    receipt.artifactDigest !== artifactDigest ||
    boot.publication.artifactDigest !== artifactDigest ||
    boot.publication.publicationRef !== receipt.publicationRef ||
    boot.publication.publicationDigest !== receipt.publicationDigest ||
    boot.publication.releaseImageId !== receipt.releaseImageId ||
    receipt.serverSuccessorDigest !== successorDigest
  ) {
    throw productionHostActivationFault(
      "durable-identity-mismatch",
      "publisher receipt, artifact and sealed publication identity differ",
    );
  }
  // The publisher writes the server NF record's successor beside its receipt.
  let successor: Uint8Array | undefined;
  if (successorDigest !== undefined) {
    try {
      successor = await readArtifactRegularFile(join(dirname(receiptPath), SERVER_SUCCESSOR_FILE));
    } catch {
      throw productionHostActivationFault(
        "durable-identity-mismatch",
        "publisher server successor is absent",
      );
    }
    try {
      verifyServerSuccessorDigest(boot.publication, successor);
    } catch {
      throw productionHostActivationFault(
        "durable-identity-mismatch",
        "publisher server successor differs from the sealed digest",
      );
    }
  }
  const store = new FsArtifactStore(stageRoot, { moduleExecutorEnvironmentAbi: targetAbi });
  const publishedReleaseImageId = await store.publish(artifact);
  if (publishedReleaseImageId !== boot.publication.releaseImageId) {
    throw productionHostActivationFault(
      "release-image-mismatch",
      "published ReleaseImage differs from authenticated publication identity",
    );
  }
  const versionRoot = join(stageRoot, artifact.tenantId, artifact.v);
  await writeFile(join(versionRoot, "BOOT.json"), `${JSON.stringify(envelope)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  await writeFile(
    join(versionRoot, "publication.json"),
    `${JSON.stringify({ revision: 4, versionId: artifact.v, ...boot.publication })}\n`,
    { flag: "wx", mode: 0o600 },
  );
  if (successor !== undefined) {
    await writeFile(join(versionRoot, SERVER_SUCCESSOR_FILE), successor, {
      flag: "wx",
      mode: 0o600,
    });
  }
  await writeFile(
    join(stageRoot, "expected.json"),
    `${JSON.stringify({
      revision: 2,
      tenantId: artifact.tenantId,
      versionId: artifact.v,
      token: boot.launch.token,
      generation: boot.launch.generation,
      releaseImageId: boot.publication.releaseImageId,
      activationDigest: boot.activationDigest,
    })}\n`,
    { flag: "wx", mode: 0o600 },
  );
  await writeFile(join(stageRoot, "version"), `${artifact.v}\n`, { flag: "wx", mode: 0o600 });
}

export interface ProductionPublicationLockDependencies {
  /** Owner liveness is the stat-only start time; it needs no access to the owner's executable. */
  readonly processIdentity: ProcessIdentity;
  readonly activationLock: ActivationLock;
}

const NODE_PUBLICATION_LOCK_DEPENDENCIES: ProductionPublicationLockDependencies = Object.freeze({
  processIdentity: nodeProcessIdentity,
  activationLock: nodeActivationLock,
});

/**
 * `null` means the process is gone. A malformed start time refuses; it is never treated as a
 * start time.
 */
async function ownerStart(processIdentity: ProcessIdentity, pid: number): Promise<string | null> {
  try {
    return await processIdentity.startTime(pid);
  } catch (error) {
    if (error instanceof TypeError) {
      throw productionHostActivationFault(
        "publication-lock-refused",
        "publisher owner identity is unavailable",
      );
    }
    throw error;
  }
}

async function openDirectoryNoFollow(path: string, label: string) {
  try {
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    if (!(await handle.stat()).isDirectory()) {
      await handle.close();
      throw new TypeError(`${label} is not a directory`);
    }
    return handle;
  } catch {
    throw productionHostActivationFault(
      "publication-lock-refused",
      `${label} is not an exact directory`,
    );
  }
}

async function lockOwner(lockPath: string): Promise<
  Readonly<{
    revision: 1;
    pid: number;
    start: string;
    token: string;
    directoryIdentity: OwnedFileIdentity;
    ownerIdentity: OwnedFileIdentity;
  }>
> {
  const lock = await openDirectoryNoFollow(lockPath, "publication lock");
  try {
    const entries = await readdir(nodeOwnedDirectory.directoryPath(lock), { withFileTypes: true });
    if (
      entries.length !== 1 ||
      entries[0]?.name !== "owner.json" ||
      !entries[0].isFile() ||
      entries[0].isSymbolicLink()
    ) {
      throw productionHostActivationFault(
        "publication-lock-refused",
        "publication lock has invalid contents",
      );
    }
    const ownerFile = await nodeOwnedDirectory.open(
      lock,
      "owner.json",
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      if (!(await ownerFile.stat()).isFile())
        throw new TypeError("lock owner is not a regular file");
      let owner: Record<string, unknown>;
      try {
        const value = JSON.parse(await ownerFile.readFile("utf8")) as unknown;
        if (value === null || typeof value !== "object" || Array.isArray(value))
          throw new TypeError();
        owner = value as Record<string, unknown>;
        const keys = Object.keys(owner).sort();
        if (keys.join("\0") !== ["pid", "revision", "start", "token"].join("\0"))
          throw new TypeError();
      } catch {
        throw productionHostActivationFault(
          "publication-lock-refused",
          "publication lock owner is malformed",
        );
      }
      if (
        owner.revision !== 1 ||
        !Number.isSafeInteger(owner.pid) ||
        (owner.pid as number) < 1 ||
        typeof owner.start !== "string" ||
        !/^[0-9]+$/u.test(owner.start) ||
        typeof owner.token !== "string" ||
        !/^[0-9a-f]{32}$/u.test(owner.token)
      ) {
        throw productionHostActivationFault(
          "publication-lock-refused",
          "publication lock owner is malformed",
        );
      }
      return Object.freeze({
        revision: 1,
        pid: owner.pid as number,
        start: owner.start,
        token: owner.token,
        directoryIdentity: ownedFileIdentity(await lock.stat()),
        ownerIdentity: ownedFileIdentity(await ownerFile.stat()),
      });
    } finally {
      await ownerFile.close();
    }
  } finally {
    await lock.close();
  }
}

/**
 * The persistent guard inode serializes only ownership changes. The durable PID
 * lock still owns the deployment. In particular, two stale recoverers cannot
 * rename a newly acquired owner's lock after observing the same dead owner.
 */
async function publicationLockGuard(
  path: string,
  activationLock: ActivationLock,
): Promise<() => Promise<void>> {
  const file = await open(
    path,
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.nlink !== 1 || (stats.mode & 0o777) !== 0o600) {
      throw new TypeError("publication guard is not a private regular file");
    }
    let hold;
    try {
      hold = await activationLock.acquire(file, { timeoutSeconds: 10 });
    } catch (error) {
      if (error instanceof ActivationLockUnavailableError) {
        throw new Error("publication lock guard could not be acquired", { cause: error });
      }
      throw error;
    }
    return async () => {
      await hold.release();
      await file.close();
    };
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function productionPublicationLock(
  command: "acquire-lock" | "release-lock",
  args: readonly string[],
  dependencies: ProductionPublicationLockDependencies = NODE_PUBLICATION_LOCK_DEPENDENCIES,
): Promise<string | undefined> {
  if (
    (command === "acquire-lock" && args.length !== 3) ||
    (command === "release-lock" && args.length !== 3)
  ) {
    throw productionHostActivationFault(
      "publication-lock-refused",
      `${command} arguments are invalid`,
    );
  }
  const [rootPath, tenantId, ownerOrToken] = args;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(tenantId)) {
    throw productionHostActivationFault(
      "publication-lock-refused",
      "publication lock tenant is invalid",
    );
  }
  let root;
  try {
    root = await openArtifactDirectory(rootPath);
  } catch {
    throw productionHostActivationFault(
      "publication-lock-refused",
      "publication lock root is not an exact directory",
    );
  }
  const lockName = `${tenantId}.publish.lock`;
  const lockPath = nodeOwnedDirectory.pathWithin(root, lockName);
  let releaseGuard: (() => Promise<void>) | undefined;
  try {
    releaseGuard = await publicationLockGuard(
      nodeOwnedDirectory.pathWithin(root, `.${tenantId}.publish.guard`),
      dependencies.activationLock,
    );
    if (command === "release-lock") {
      if (!/^[0-9a-f]{32}$/u.test(ownerOrToken))
        throw productionHostActivationFault(
          "publication-lock-refused",
          "publication lock token is invalid",
        );
      const owner = await lockOwner(lockPath);
      if (owner.token !== ownerOrToken)
        throw productionHostActivationFault(
          "publication-lock-refused",
          "publication lock is owned by another publisher",
        );
      await removeOwnedEntry(root, lockName, {
        expected: owner.directoryIdentity,
        expectedChildren: { "owner.json": owner.ownerIdentity },
      });
      await root.sync();
      return undefined;
    }
    const ownerPid = Number(ownerOrToken);
    if (!Number.isSafeInteger(ownerPid) || ownerPid < 1)
      throw productionHostActivationFault(
        "publication-lock-refused",
        "publication lock owner pid is invalid",
      );
    const start = await ownerStart(dependencies.processIdentity, ownerPid);
    if (start === null) {
      throw productionHostActivationFault(
        "publication-lock-refused",
        "publication lock ownership transition refused",
      );
    }
    try {
      await mkdir(lockPath, { mode: 0o700 });
    } catch (error) {
      if ((error as { code?: unknown }).code !== "EEXIST") throw error;
      const prior = await lockOwner(lockPath);
      let live = false;
      try {
        live = (await ownerStart(dependencies.processIdentity, prior.pid)) === prior.start;
      } catch {
        live = false;
      }
      if (live)
        throw productionHostActivationFault(
          "publication-lock-refused",
          "another publisher owns this tenant publication boundary",
        );
      await removeOwnedEntry(root, lockName, {
        expected: prior.directoryIdentity,
        expectedChildren: { "owner.json": prior.ownerIdentity },
      });
      await mkdir(lockPath, { mode: 0o700 });
    }
    const token = randomToken(16, "hex");
    const lockDirectory = await openDirectoryNoFollow(lockPath, "new publication lock");
    try {
      const ownerFile = await nodeOwnedDirectory.open(
        lockDirectory,
        "owner.json",
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await ownerFile.writeFile(
          `${JSON.stringify({ revision: 1, pid: ownerPid, start, token })}\n`,
        );
        await ownerFile.sync();
      } finally {
        await ownerFile.close();
      }
      await lockDirectory.sync();
    } finally {
      await lockDirectory.close();
    }
    await root.sync();
    return token;
  } catch (error) {
    if (
      (error as { repair?: { params?: { reason?: unknown } } }).repair?.params?.reason ===
      "publication-lock-refused"
    )
      throw error;
    throw productionHostActivationFault(
      "publication-lock-refused",
      "publication lock ownership transition refused",
    );
  } finally {
    await releaseGuard?.();
    await root.close();
  }
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const [command, ...rest] = args;
  if (command === "write-expected" || command === "next-generation")
    return bootCommand(command, rest);
  if (command === "compare-boot") return compareBoot(rest);
  if (command === "admit-stage") return admitStage(rest);
  if (command === "acquire-lock" || command === "release-lock") {
    const token = await productionPublicationLock(command, rest);
    if (token !== undefined) process.stdout.write(token);
    return;
  }
  return publish(args);
}

function diagnostic(error: unknown): Readonly<Record<string, unknown>> {
  const value =
    error !== null && typeof error === "object" ? (error as Record<string, unknown>) : undefined;
  // A coded refusal (a held project lease is KST_MUTATION_LEASE_UNAVAILABLE `held`) passes through as raised.
  if (
    typeof value?.code === "string" &&
    /^KST_[A-Z0-9_]+$/u.test(value.code) &&
    typeof value.fault === "string" &&
    value.repair !== null &&
    typeof value.repair === "object"
  ) {
    return Object.freeze({
      code: value.code,
      fault: value.fault,
      message: error instanceof Error ? error.message : "activation handoff refused",
      repair: value.repair,
    });
  }
  const wrapped = productionHostActivationFault(
    "malformed-activation-shape",
    error instanceof Error ? error.message : "activation handoff refused",
  );
  return Object.freeze({
    code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
    fault: "system",
    message: wrapped.message,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({
        component: "project-host-activation-handoff",
        reason: "malformed-activation-shape",
      }),
    }),
  });
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  main().catch((error) => {
    process.stderr.write(`${JSON.stringify(diagnostic(error))}\n`);
    process.exitCode = 2;
  });
}
