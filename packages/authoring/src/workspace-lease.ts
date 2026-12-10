import {
  mkdir as nodeMkdir,
  open as nodeOpen,
  readFile as nodeReadFile,
  rename as nodeRename,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";

import type {
  AttachmentMetadata,
  AttachmentMetadataStore,
  CanonicalManagedWorkspaceRoot,
  ManagedWorkspaceRoot,
  WorkspaceLease,
  WorkspaceLeaseFailureReason,
  WorkspaceLeaseManager,
  WorkspaceLeaseResult,
  WorkspaceReadFs,
} from "./workspace-environment-contracts.js";

const METADATA_REVISION = 1 as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
};

const isValidAttachmentId = (attachmentId: unknown): attachmentId is string =>
  typeof attachmentId === "string" && attachmentId.length > 0 && !attachmentId.includes("\0");

/** The one normalizer/validator used for both acquired and persisted logical roots. */
const normalizeProjectPrefix = (prefix: unknown): string | null => {
  if (typeof prefix !== "string") return null;
  if (prefix === "") return "";
  if (
    prefix.includes("\\") ||
    prefix.includes("\0") ||
    prefix.endsWith("/") ||
    posix.isAbsolute(prefix)
  ) {
    return null;
  }
  const segments = prefix.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }
  return posix.normalize(prefix) === prefix ? prefix : null;
};

const freezeRoots = (
  roots: readonly CanonicalManagedWorkspaceRoot[],
): readonly CanonicalManagedWorkspaceRoot[] =>
  Object.freeze(
    roots.map((root) =>
      Object.freeze({
        realPath: root.realPath,
        projectPathPrefix: root.projectPathPrefix,
      }),
    ),
  );

const rootsBytes = (roots: readonly CanonicalManagedWorkspaceRoot[]): string =>
  JSON.stringify(roots);

/**
 * Shared pure validation boundary for memory values, parsed files, and injected
 * metadata-store results. It also returns a detached frozen value.
 */
const validateMetadata = (value: unknown, expectedAttachmentId?: string): AttachmentMetadata => {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["revision", "attachmentId", "bindingIncarnation", "roots"])
  ) {
    throw new Error("Invalid attachment metadata");
  }

  const revision = value.revision;
  const attachmentId = value.attachmentId;
  const bindingIncarnation = value.bindingIncarnation;
  const rootsValue = value.roots;
  if (
    revision !== METADATA_REVISION ||
    !isValidAttachmentId(attachmentId) ||
    (expectedAttachmentId !== undefined && attachmentId !== expectedAttachmentId) ||
    typeof bindingIncarnation !== "number" ||
    !Number.isSafeInteger(bindingIncarnation) ||
    bindingIncarnation < 0 ||
    !Array.isArray(rootsValue)
  ) {
    throw new Error("Invalid attachment metadata");
  }

  const rootsLength = rootsValue.length;
  if (!Number.isSafeInteger(rootsLength) || rootsLength < 1) {
    throw new Error("Invalid attachment metadata");
  }

  const roots: CanonicalManagedWorkspaceRoot[] = [];
  for (let index = 0; index < rootsLength; index += 1) {
    const root = rootsValue[index];
    if (!isRecord(root) || !hasExactKeys(root, ["realPath", "projectPathPrefix"])) {
      throw new Error("Invalid attachment metadata root");
    }

    const realPath = root.realPath;
    const projectPathPrefix = root.projectPathPrefix;
    if (
      typeof realPath !== "string" ||
      realPath.length === 0 ||
      typeof projectPathPrefix !== "string" ||
      normalizeProjectPrefix(projectPathPrefix) !== projectPathPrefix
    ) {
      throw new Error("Invalid attachment metadata root");
    }
    roots.push({ realPath, projectPathPrefix });
  }

  return Object.freeze({
    revision: METADATA_REVISION,
    attachmentId,
    bindingIncarnation,
    roots: freezeRoots(roots),
  });
};

const nextMetadata = (
  attachmentId: string,
  roots: readonly CanonicalManagedWorkspaceRoot[],
  previous: AttachmentMetadata | null,
): AttachmentMetadata => {
  if (!isValidAttachmentId(attachmentId)) throw new Error("Invalid attachment id");
  const canonicalRoots = freezeRoots(roots);
  const candidateRoots = validateMetadata({
    revision: METADATA_REVISION,
    attachmentId,
    bindingIncarnation: 0,
    roots: canonicalRoots,
  }).roots;
  if (
    previous !== null &&
    JSON.stringify(previous.roots.map((root) => root.projectPathPrefix)) !==
      JSON.stringify(candidateRoots.map((root) => root.projectPathPrefix))
  ) {
    throw new Error("Attachment root mapping differs from its durable metadata");
  }
  const priorIncarnation = previous?.bindingIncarnation ?? 0;
  if (priorIncarnation >= Number.MAX_SAFE_INTEGER) {
    throw new Error("Attachment binding incarnation exhausted");
  }
  return validateMetadata({
    revision: METADATA_REVISION,
    attachmentId,
    bindingIncarnation: priorIncarnation + 1,
    roots: candidateRoots,
  });
};

export class MemoryAttachmentMetadataStore implements AttachmentMetadataStore {
  private readonly records = new Map<string, AttachmentMetadata>();
  private operationTail: Promise<void> = Promise.resolve();

  async load(attachmentId: string): Promise<AttachmentMetadata | null> {
    if (!isValidAttachmentId(attachmentId)) throw new Error("Invalid attachment id");
    const metadata = this.records.get(attachmentId);
    return metadata === undefined ? null : validateMetadata(metadata, attachmentId);
  }

  beginIncarnation(
    attachmentId: string,
    roots: readonly CanonicalManagedWorkspaceRoot[],
  ): Promise<AttachmentMetadata> {
    return this.serialize(async () => {
      const previous = await this.load(attachmentId);
      const metadata = nextMetadata(attachmentId, roots, previous);
      this.records.set(attachmentId, metadata);
      return validateMetadata(metadata, attachmentId);
    });
  }

  private async serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationTail.then(operation, operation);
    this.operationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

export interface AttachmentMetadataFileHandle {
  writeFile(data: string): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** Narrow publication authority used by the production filesystem store. */
export interface AttachmentMetadataFileSystem {
  mkdir(path: string): Promise<void>;
  readFile(path: string): Promise<string>;
  open(path: string, flags: "r" | "w"): Promise<AttachmentMetadataFileHandle>;
  rename(from: string, to: string): Promise<void>;
}

export const nodeAttachmentMetadataFileSystem: AttachmentMetadataFileSystem = {
  async mkdir(path) {
    await nodeMkdir(path, { recursive: true });
  },
  readFile(path) {
    return nodeReadFile(path, "utf8");
  },
  open(path, flags) {
    return nodeOpen(path, flags);
  },
  async rename(from, to) {
    await nodeRename(from, to);
  },
};

const isNotFound = (error: unknown): boolean => isRecord(error) && error.code === "ENOENT";

export class FsAttachmentMetadataStore implements AttachmentMetadataStore {
  private readonly attachmentsDir: string;
  private operationTail: Promise<void> = Promise.resolve();

  constructor(
    stateDir: string,
    private readonly fileSystem: AttachmentMetadataFileSystem = nodeAttachmentMetadataFileSystem,
  ) {
    this.attachmentsDir = join(stateDir, "attachments");
  }

  async load(attachmentId: string): Promise<AttachmentMetadata | null> {
    return this.loadUnlocked(attachmentId);
  }

  beginIncarnation(
    attachmentId: string,
    roots: readonly CanonicalManagedWorkspaceRoot[],
  ): Promise<AttachmentMetadata> {
    return this.serialize(async () => {
      const previous = await this.loadUnlocked(attachmentId);
      const metadata = nextMetadata(attachmentId, roots, previous);
      await this.publish(metadata);
      return validateMetadata(metadata, attachmentId);
    });
  }

  private async serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationTail.then(operation, operation);
    this.operationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async loadUnlocked(attachmentId: string): Promise<AttachmentMetadata | null> {
    if (!isValidAttachmentId(attachmentId)) throw new Error("Invalid attachment id");
    await this.fileSystem.mkdir(this.attachmentsDir);
    try {
      const bytes = await this.fileSystem.readFile(this.recordPath(attachmentId));
      const metadata = validateMetadata(JSON.parse(bytes) as unknown, attachmentId);
      return validateMetadata(
        {
          ...metadata,
          roots: metadata.roots.map((root) => ({
            ...root,
            realPath: resolve(this.attachmentsDir, root.realPath),
          })),
        },
        attachmentId,
      );
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  private async publish(metadata: AttachmentMetadata): Promise<void> {
    const finalPath = this.recordPath(metadata.attachmentId);
    const temporaryPath = `${finalPath}.tmp`;
    const bytes = `${JSON.stringify({
      ...metadata,
      roots: metadata.roots.map((root) => ({
        ...root,
        realPath: relative(this.attachmentsDir, root.realPath) || ".",
      })),
    })}\n`;
    const file = await this.fileSystem.open(temporaryPath, "w");
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await this.fileSystem.rename(temporaryPath, finalPath);
    const directory = await this.fileSystem.open(this.attachmentsDir, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }

  private recordPath(attachmentId: string): string {
    return join(this.attachmentsDir, `${encodeURIComponent(attachmentId)}.json`);
  }
}

type WorkspaceLeaseRefusal = Extract<WorkspaceLeaseResult, { readonly kind: "refused" }>;

const refused = (
  reason: WorkspaceLeaseFailureReason,
  paths: readonly string[],
): WorkspaceLeaseRefusal =>
  Object.freeze({ kind: "refused", reason, paths: Object.freeze([...paths]) });

const isSameOrAncestor = (ancestor: string, candidate: string): boolean => {
  const remainder = relative(ancestor, candidate);
  return (
    remainder === "" ||
    (remainder !== ".." && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder))
  );
};

const pathsOverlap = (left: string, right: string): boolean =>
  isSameOrAncestor(left, right) || isSameOrAncestor(right, left);

const logicalPrefixContains = (ancestor: string, candidate: string): boolean =>
  ancestor === "" || candidate.startsWith(`${ancestor}/`);

interface ActiveLease {
  readonly attachmentId: string;
  readonly bindingIncarnation: number;
  readonly roots: readonly CanonicalManagedWorkspaceRoot[];
  readonly machineOwnedPaths: readonly string[];
  readonly token: string;
}

class ProcessWorkspaceLeaseCoordinator {
  private readonly active = new Set<ActiveLease>();
  private operationTail: Promise<void> = Promise.resolve();

  serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationTail.then(operation, operation);
    this.operationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  activeLeases(): Iterable<ActiveLease> {
    return this.active.values();
  }

  activate(entry: ActiveLease): void {
    this.active.add(entry);
  }

  release(entry: ActiveLease): Promise<void> {
    return this.serialize(async () => {
      this.active.delete(entry);
    });
  }
}

const processWorkspaceLeaseCoordinator = new ProcessWorkspaceLeaseCoordinator();

interface CanonicalizedRoots {
  readonly kind: "canonical";
  readonly roots: readonly CanonicalManagedWorkspaceRoot[];
}

interface CanonicalizedMachinePaths {
  readonly kind: "canonical";
  readonly paths: readonly string[];
}

interface DetachedAcquireRequest {
  readonly kind: "detached-request";
  readonly request: {
    readonly attachmentId: string;
    readonly roots: readonly ManagedWorkspaceRoot[];
    readonly machineOwnedPaths: readonly string[];
  };
}

const invalidValuePath = (value: unknown): string => (typeof value === "string" ? value : "");

const snapshotAcquireRequest = (value: unknown): DetachedAcquireRequest | WorkspaceLeaseRefusal => {
  let request: Record<string, unknown>;
  try {
    if (!isRecord(value)) return refused("invalid-attachment", []);
    request = value;
  } catch {
    return refused("invalid-attachment", []);
  }

  let attachmentId: unknown;
  try {
    attachmentId = request.attachmentId;
  } catch {
    return refused("invalid-attachment", []);
  }
  if (!isValidAttachmentId(attachmentId)) {
    return refused("invalid-attachment", [invalidValuePath(attachmentId)]);
  }

  let requestedRoots: unknown;
  try {
    requestedRoots = request.roots;
    if (!Array.isArray(requestedRoots) || requestedRoots.length === 0) {
      return refused("missing-root", []);
    }
  } catch {
    return refused("missing-root", []);
  }
  const roots: ManagedWorkspaceRoot[] = [];
  try {
    for (const requestedRoot of requestedRoots) {
      if (!isRecord(requestedRoot)) return refused("missing-root", []);
      const physicalPath = requestedRoot.physicalPath;
      if (typeof physicalPath !== "string") {
        return refused("missing-root", [invalidValuePath(physicalPath)]);
      }
      const requestedPrefix = requestedRoot.projectPathPrefix;
      const projectPathPrefix = normalizeProjectPrefix(requestedPrefix);
      if (projectPathPrefix === null) {
        return refused("project-path-collision", [invalidValuePath(requestedPrefix)]);
      }
      roots.push(Object.freeze({ physicalPath, projectPathPrefix }));
    }
  } catch {
    return refused("missing-root", []);
  }

  let requestedMachinePaths: unknown;
  try {
    requestedMachinePaths = request.machineOwnedPaths;
    if (!Array.isArray(requestedMachinePaths)) {
      return refused("invalid-machine-output", []);
    }
  } catch {
    return refused("invalid-machine-output", []);
  }
  const machineOwnedPaths: string[] = [];
  try {
    for (const requestedPath of requestedMachinePaths) {
      if (typeof requestedPath !== "string") {
        return refused("invalid-machine-output", [invalidValuePath(requestedPath)]);
      }
      machineOwnedPaths.push(requestedPath);
    }
  } catch {
    return refused("invalid-machine-output", []);
  }

  return Object.freeze({
    kind: "detached-request",
    request: Object.freeze({
      attachmentId,
      roots: Object.freeze(roots),
      machineOwnedPaths: Object.freeze(machineOwnedPaths),
    }),
  });
};

export class WorkspaceLeaseRevokedError extends Error {
  readonly code = "WORKSPACE_LEASE_REVOKED" as const;

  constructor() {
    super("Workspace lease has been released");
    this.name = "WorkspaceLeaseRevokedError";
  }
}

export function createProcessWorkspaceLeaseManager(input: {
  readonly metadata: AttachmentMetadataStore;
  readonly pathFs: Pick<WorkspaceReadFs, "realpath" | "lstat">;
  readonly mintToken: () => string;
}): WorkspaceLeaseManager {
  const metadata = input.metadata;
  const pathFs = input.pathFs;
  const mintToken = input.mintToken;

  const canonicalizeRoots = async (
    requestedRoots: readonly ManagedWorkspaceRoot[],
  ): Promise<CanonicalizedRoots | WorkspaceLeaseResult> => {
    if (!Array.isArray(requestedRoots) || requestedRoots.length === 0) {
      return refused("missing-root", []);
    }
    const roots: CanonicalManagedWorkspaceRoot[] = [];
    for (const requested of requestedRoots) {
      if (!isRecord(requested) || typeof requested.physicalPath !== "string") {
        return refused("missing-root", []);
      }
      let realPath: string;
      try {
        realPath = resolve(await pathFs.realpath(requested.physicalPath));
        if ((await pathFs.lstat(realPath)).kind !== "directory") {
          return refused("missing-root", [requested.physicalPath]);
        }
      } catch {
        return refused("missing-root", [requested.physicalPath]);
      }
      const projectPathPrefix = normalizeProjectPrefix(requested.projectPathPrefix);
      if (projectPathPrefix === null) {
        return refused("project-path-collision", [String(requested.projectPathPrefix)]);
      }
      roots.push({ realPath, projectPathPrefix });
    }
    return { kind: "canonical", roots: freezeRoots(roots) };
  };

  const canonicalizeMachinePaths = async (
    requestedPaths: readonly string[],
  ): Promise<CanonicalizedMachinePaths | WorkspaceLeaseResult> => {
    if (!Array.isArray(requestedPaths)) return refused("invalid-machine-output", []);
    const paths: string[] = [];
    for (const requestedPath of requestedPaths) {
      if (typeof requestedPath !== "string" || requestedPath.length === 0) {
        return refused("invalid-machine-output", [String(requestedPath)]);
      }
      try {
        const stat = await pathFs.lstat(requestedPath);
        if (stat.kind === "symlink" || stat.kind === "other") {
          return refused("invalid-machine-output", [requestedPath]);
        }
        paths.push(resolve(await pathFs.realpath(requestedPath)));
        continue;
      } catch (error) {
        if (!isNotFound(error)) return refused("invalid-machine-output", [requestedPath]);
      }

      const parent = dirname(requestedPath);
      const name = basename(requestedPath);
      if (name === "" || name === "." || name === "..") {
        return refused("invalid-machine-output", [requestedPath]);
      }
      try {
        await pathFs.lstat(parent);
        const realParent = resolve(await pathFs.realpath(parent));
        if ((await pathFs.lstat(realParent)).kind !== "directory") {
          return refused("invalid-machine-output", [requestedPath]);
        }
        paths.push(join(realParent, name));
      } catch {
        return refused("invalid-machine-output", [requestedPath]);
      }
    }
    return { kind: "canonical", paths: Object.freeze(paths) };
  };

  const acquireSerialized = async (request: {
    readonly attachmentId: string;
    readonly roots: readonly ManagedWorkspaceRoot[];
    readonly machineOwnedPaths: readonly string[];
  }): Promise<WorkspaceLeaseResult> => {
    if (!isValidAttachmentId(request.attachmentId)) {
      return refused("invalid-attachment", [String(request.attachmentId)]);
    }

    const canonicalRoots = await canonicalizeRoots(request.roots);
    if (canonicalRoots.kind !== "canonical") return canonicalRoots;
    const machinePaths = await canonicalizeMachinePaths(request.machineOwnedPaths);
    if (machinePaths.kind !== "canonical") return machinePaths;

    for (let left = 0; left < canonicalRoots.roots.length; left += 1) {
      const leftRoot = canonicalRoots.roots[left]!;
      for (let right = left + 1; right < canonicalRoots.roots.length; right += 1) {
        const rightRoot = canonicalRoots.roots[right]!;
        if (pathsOverlap(leftRoot.realPath, rightRoot.realPath)) {
          return refused("overlapping-root", [leftRoot.realPath, rightRoot.realPath]);
        }
        if (leftRoot.projectPathPrefix === rightRoot.projectPathPrefix) {
          return refused("duplicate-project-prefix", [
            leftRoot.projectPathPrefix,
            rightRoot.projectPathPrefix,
          ]);
        }
        if (
          logicalPrefixContains(leftRoot.projectPathPrefix, rightRoot.projectPathPrefix) ||
          logicalPrefixContains(rightRoot.projectPathPrefix, leftRoot.projectPathPrefix)
        ) {
          return refused("project-path-collision", [
            leftRoot.projectPathPrefix,
            rightRoot.projectPathPrefix,
          ]);
        }
      }
    }

    for (const root of canonicalRoots.roots) {
      for (const lease of processWorkspaceLeaseCoordinator.activeLeases()) {
        for (const activeRoot of lease.roots) {
          if (pathsOverlap(root.realPath, activeRoot.realPath)) {
            return refused("overlapping-root", [root.realPath, activeRoot.realPath]);
          }
        }
        for (const activeMachinePath of lease.machineOwnedPaths) {
          if (pathsOverlap(root.realPath, activeMachinePath)) {
            return refused("machine-output-inside-managed-root", [
              root.realPath,
              activeMachinePath,
            ]);
          }
        }
      }
      for (const machinePath of machinePaths.paths) {
        if (pathsOverlap(root.realPath, machinePath)) {
          return refused("machine-output-inside-managed-root", [root.realPath, machinePath]);
        }
      }
    }
    for (const machinePath of machinePaths.paths) {
      for (const lease of processWorkspaceLeaseCoordinator.activeLeases()) {
        for (const activeRoot of lease.roots) {
          if (pathsOverlap(activeRoot.realPath, machinePath)) {
            return refused("machine-output-inside-managed-root", [
              activeRoot.realPath,
              machinePath,
            ]);
          }
        }
      }
    }

    const begun = validateMetadata(
      await metadata.beginIncarnation(request.attachmentId, canonicalRoots.roots),
      request.attachmentId,
    );
    if (
      begun.bindingIncarnation < 1 ||
      rootsBytes(begun.roots) !== rootsBytes(canonicalRoots.roots)
    ) {
      throw new Error("Attachment metadata store returned a mismatched incarnation");
    }
    const token = mintToken();
    const entry: ActiveLease = Object.freeze({
      attachmentId: request.attachmentId,
      bindingIncarnation: begun.bindingIncarnation,
      roots: freezeRoots(canonicalRoots.roots),
      machineOwnedPaths: Object.freeze([...machinePaths.paths]),
      token,
    });
    processWorkspaceLeaseCoordinator.activate(entry);

    let generation = 0;
    let revoked = false;
    const lease: WorkspaceLease = Object.freeze({
      attachmentId: entry.attachmentId,
      bindingIncarnation: entry.bindingIncarnation,
      roots: freezeRoots(entry.roots),
      token: entry.token,
      nextGeneration(): number {
        if (revoked) throw new WorkspaceLeaseRevokedError();
        if (generation >= Number.MAX_SAFE_INTEGER) {
          throw new Error("Workspace generation exhausted");
        }
        generation += 1;
        return generation;
      },
      release(): Promise<void> {
        revoked = true;
        return processWorkspaceLeaseCoordinator.release(entry);
      },
    });
    return Object.freeze({ kind: "acquired", lease });
  };

  return Object.freeze({
    acquire(request: {
      readonly attachmentId: string;
      readonly roots: readonly ManagedWorkspaceRoot[];
      readonly machineOwnedPaths: readonly string[];
    }): Promise<WorkspaceLeaseResult> {
      const snapshot = snapshotAcquireRequest(request);
      return processWorkspaceLeaseCoordinator.serialize(async () =>
        snapshot.kind === "detached-request" ? acquireSerialized(snapshot.request) : snapshot,
      );
    },
  });
}

export type {
  AttachmentMetadata,
  AttachmentMetadataStore,
  CanonicalManagedWorkspaceRoot,
  ManagedWorkspaceRoot,
  WorkspaceLease,
  WorkspaceLeaseFailureReason,
  WorkspaceLeaseManager,
  WorkspaceLeaseResult,
} from "./workspace-environment-contracts.js";
