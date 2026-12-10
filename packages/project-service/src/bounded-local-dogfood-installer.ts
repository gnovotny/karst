import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { nodeOwnedDirectory } from "@karst/os/node";
import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import type { ProjectAssetMimeV2 } from "@karst/nf-transform/project-asset-roster";
import type {
  InstallationResult,
  InstallReceipt,
  WorkspaceLease,
} from "@karst/authoring/project-workspace";
import {
  isSelectedSavedProjectAssetPathV2,
  isSelectedSavedProjectSourcePathV2,
  savedProjectAssetV1,
  savedWorkspaceContentIdV2,
} from "@karst/authoring/project-session";
import type {
  NativeWorkspaceContentInstallerV2,
  NativeWorkspaceContentInstallationObserverV2,
} from "@karst/authoring/project-workspace";
import type { NativeWorkspaceContentInstallationPlanV2 } from "@karst/authoring/project-workspace";
import { sameWorkspaceRevisionRef, type WorkspaceRevisionRef } from "@karst/atlas";

/**
 * Pre-mutation observation available to the current service. Generation
 * mismatch before writes is stale basis; continuity loss is a closed refusal.
 * Watcher events caused by this adapter's own writes are not extra activity.
 */
export interface BoundedLocalDogfoodInstallObservation {
  readonly currentWorkspace?: WorkspaceRevisionRef | null;
  readonly continuityLost?: boolean;
  readonly extraActivity?: boolean;
}

interface ScannedProjectContent {
  readonly kind: "source" | "asset";
  readonly canonicalPath: string;
  readonly physicalPath: string;
  readonly identity: string;
  readonly byteLength: number;
  readonly mimeType?: string;
}

const contentKey = (value: Pick<ScannedProjectContent, "kind" | "canonicalPath">) =>
  `${value.kind}\0${value.canonicalPath}`;

async function collectSelectedProjectContent(
  lease: WorkspaceLease,
  signal: AbortSignal,
  observe: NativeWorkspaceContentInstallationObserverV2,
): Promise<{ readonly files: readonly ScannedProjectContent[]; readonly invalid: boolean }> {
  observe("scan-started");
  const files: ScannedProjectContent[] = [];
  const pending: Array<{ readonly physicalPath: string; readonly prefix: string }> = [];
  let invalid = false;
  let observed = 0;
  for (const root of lease.roots) {
    const stat = await lstat(root.realPath);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      invalid = true;
      continue;
    }
    pending.push({ physicalPath: root.realPath, prefix: root.projectPathPrefix });
  }
  while (pending.length > 0) {
    if (signal.aborted) throw new Error("aborted");
    const directory = pending.pop()!;
    const entries = await readdir(directory.physicalPath);
    observe("directory-read");
    entries.sort();
    for (const entry of entries) {
      observe("entry-enumerated");
      observed += 1;
      if (observed > MAX_OBSERVED_ENTRIES) throw new Error("workspace entry bound exceeded");
      const physicalPath = join(directory.physicalPath, entry);
      const canonicalPath = directory.prefix === "" ? entry : `${directory.prefix}/${entry}`;
      const stat = await lstat(physicalPath);
      if (stat.isSymbolicLink()) {
        invalid = true;
        continue;
      }
      if (stat.isDirectory()) {
        pending.push({ physicalPath, prefix: canonicalPath });
        continue;
      }
      if (!stat.isFile()) {
        invalid = true;
        continue;
      }
      const kind = isSelectedSavedProjectSourcePathV2(canonicalPath)
        ? ("source" as const)
        : isSelectedSavedProjectAssetPathV2(canonicalPath)
          ? ("asset" as const)
          : null;
      if (kind === null) continue;
      const bytes = new Uint8Array(await readFile(physicalPath));
      observe("file-read", bytes.byteLength);
      observe("hash-started");
      if (kind === "source") {
        const identity = await sourceContentHash(bytes);
        observe("hash-completed");
        files.push(
          Object.freeze({
            kind,
            canonicalPath,
            physicalPath,
            identity,
            byteLength: bytes.byteLength,
          }),
        );
      } else {
        const saved = savedProjectAssetV1(canonicalPath, bytes);
        observe("hash-completed");
        files.push(
          Object.freeze({
            kind,
            canonicalPath,
            physicalPath,
            identity: saved.contentId,
            byteLength: saved.byteLength,
            mimeType: saved.mimeType,
          }),
        );
      }
    }
  }
  files.sort((left, right) => contentKey(left).localeCompare(contentKey(right)));
  observe("scan-completed");
  return Object.freeze({ files: Object.freeze(files), invalid });
}

async function stableProjectContent(
  lease: WorkspaceLease,
  signal: AbortSignal,
  observe: NativeWorkspaceContentInstallationObserverV2,
): Promise<readonly ScannedProjectContent[] | null> {
  const first = await collectSelectedProjectContent(lease, signal, observe);
  const second = await collectSelectedProjectContent(lease, signal, observe);
  if (first.invalid || second.invalid || first.files.length !== second.files.length) return null;
  return first.files.every((file, index) => {
    const next = second.files[index];
    return (
      next !== undefined &&
      contentKey(file) === contentKey(next) &&
      file.identity === next.identity &&
      file.byteLength === next.byteLength &&
      file.mimeType === next.mimeType
    );
  })
    ? second.files
    : null;
}

function physicalPathFor(lease: WorkspaceLease, canonicalPath: string): string | null {
  const segments = canonicalPath.split("/");
  const matches = lease.roots.flatMap((root) => {
    const prefix = root.projectPathPrefix === "" ? [] : root.projectPathPrefix.split("/");
    if (
      segments.length <= prefix.length ||
      !prefix.every((part, index) => part === segments[index])
    ) {
      return [];
    }
    const target = resolve(join(root.realPath, ...segments.slice(prefix.length)));
    return belowRoot(target, root.realPath) ? [target] : [];
  });
  return matches.length === 1 ? matches[0]! : null;
}

async function projectContentId(
  files: readonly ScannedProjectContent[],
  observe: NativeWorkspaceContentInstallationObserverV2,
): Promise<string> {
  observe("workspace-id-started");
  const id = savedWorkspaceContentIdV2(
    files
      .filter((file) => file.kind === "source")
      .map((file) => ({
        canonicalPath: file.canonicalPath,
        contentHash: file.identity as `b3:${string}`,
      })),
    files
      .filter((file) => file.kind === "asset")
      .map((file) => ({
        path: file.canonicalPath,
        contentId: file.identity as `pa1_b3:${string}`,
        byteLength: file.byteLength,
        mimeType: file.mimeType as ProjectAssetMimeV2,
      })),
  );
  observe("workspace-id-completed");
  return id;
}

/**
 * Bounded local installer for one final source-and-asset accepted plan. Its
 * scan/check fence does not claim an atomic expected-old replace: a concurrent
 * editor write in the final check-to-rename window remains the accepted local
 * profile limitation, not a qualified installation.
 */
export function createBoundedLocalDogfoodContentInstaller(input: {
  readonly lease: WorkspaceLease;
  readonly observe?: () => BoundedLocalDogfoodInstallObservation;
}): NativeWorkspaceContentInstallerV2 {
  return Object.freeze({
    async install(
      plan: NativeWorkspaceContentInstallationPlanV2,
      signal: AbortSignal,
      observe: NativeWorkspaceContentInstallationObserverV2,
    ): Promise<InstallationResult> {
      if (process.platform !== "linux" || signal.aborted) return UNAVAILABLE;
      const allChanges = [...plan.sourceChanges, ...plan.assetChanges];
      const paths = allChanges.map((change) => change.path);
      if (new Set(paths).size !== paths.length) return UNSUPPORTED;
      const observation = input.observe?.() ?? {};
      if (observation.continuityLost === true) return CONTINUITY;
      if (observation.extraActivity === true) return EXTERNAL;
      if (
        observation.currentWorkspace !== undefined &&
        observation.currentWorkspace !== null &&
        !sameWorkspaceRevisionRef(observation.currentWorkspace, plan.expectedWorkspaceRevision)
      ) {
        return STALE;
      }
      const initial = await stableProjectContent(input.lease, signal, observe);
      if (
        initial === null ||
        (await projectContentId(initial, observe)) !== plan.expectedWorkspaceRevision.contentId
      ) {
        return STALE;
      }
      const picture = new Map(initial.map((file) => [contentKey(file), file] as const));
      const edits = allChanges.map((change) => {
        const physicalPath = physicalPathFor(input.lease, change.path);
        if (physicalPath === null)
          throw new TypeError("accepted installation path is not confined");
        return Object.freeze({
          physicalPath,
          operation:
            change.kind === "source"
              ? change.expectedContentHash === null
                ? ("create" as const)
                : change.targetContentHash === null
                  ? ("delete" as const)
                  : ("replace" as const)
              : change.expected === null
                ? ("create" as const)
                : change.target === null
                  ? ("delete" as const)
                  : ("replace" as const),
        });
      });
      if ((await preflightParents(input.lease, edits)) === "refuse") return UNSUPPORTED;
      const receipts: InstallReceipt[] = [];
      for (let index = 0; index < allChanges.length; index += 1) {
        if (signal.aborted)
          return receipts.length === 0 ? STALE : partial(receipts, paths.slice(index));
        const nextObservation = input.observe?.() ?? {};
        if (nextObservation.continuityLost === true || nextObservation.extraActivity === true) {
          return closedObservationForFinal(receipts, paths.slice(index), EXTERNAL);
        }
        const live = await stableProjectContent(input.lease, signal, observe);
        if (
          live === null ||
          live.length !== picture.size ||
          live.some((file) => picture.get(contentKey(file))?.identity !== file.identity)
        ) {
          return closedObservationForFinal(receipts, paths.slice(index), EXTERNAL);
        }
        const change = allChanges[index]!;
        const edit = edits[index]!;
        const key = contentKey({ kind: change.kind, canonicalPath: change.path });
        const current = picture.get(key);
        const expectedIdentity =
          change.kind === "source"
            ? change.expectedContentHash
            : (change.expected?.contentId ?? null);
        const target =
          change.kind === "source"
            ? change.targetContentHash === null
              ? null
              : {
                  identity: change.targetContentHash,
                  bytes: change.targetBytes!,
                  byteLength: change.targetBytes!.byteLength,
                }
            : change.target === null
              ? null
              : {
                  identity: change.target.contentId,
                  bytes: change.target.bytes,
                  byteLength: change.target.byteLength,
                  mimeType: change.target.mimeType,
                };
        if ((current?.identity ?? null) !== expectedIdentity) {
          return closedObservationForFinal(receipts, paths.slice(index), STALE);
        }
        observe("mutation-started");
        if (target === null) {
          await deleteConfinedFile(edit.physicalPath);
          observe("delete-completed");
          observe("mutation-completed");
          picture.delete(key);
        } else if (current === undefined) {
          await createExclusiveFile(edit.physicalPath, target.bytes);
          observe("mutation-completed", target.bytes.byteLength);
          picture.set(
            key,
            Object.freeze({
              kind: change.kind,
              canonicalPath: change.path,
              physicalPath: edit.physicalPath,
              ...target,
            }),
          );
        } else {
          await writeSiblingFile(edit.physicalPath, target.bytes);
          observe("mutation-completed", target.bytes.byteLength);
          picture.set(
            key,
            Object.freeze({
              kind: change.kind,
              canonicalPath: change.path,
              physicalPath: edit.physicalPath,
              ...target,
            }),
          );
        }
        receipts.push(
          receipt(change.path, target?.identity ?? `deleted:${expectedIdentity ?? "absent"}`),
        );
      }
      const final = await stableProjectContent(input.lease, signal, observe);
      if (
        final === null ||
        final.length !== picture.size ||
        final.some((file) => picture.get(contentKey(file))?.identity !== file.identity)
      )
        return INDETERMINATE;
      return installed(receipts);
    },
  });
}

function closedObservationForFinal(
  receipts: readonly InstallReceipt[],
  remaining: readonly string[],
  result: InstallationResult,
): InstallationResult {
  return receipts.length === 0 ? result : partial(receipts, remaining);
}

const STALE = Object.freeze({ kind: "stale" as const });
const INDETERMINATE = Object.freeze({ kind: "indeterminate" as const });
const CONTINUITY = Object.freeze({
  kind: "refused" as const,
  reason: "version-proof-unavailable" as const,
});
const EXTERNAL = Object.freeze({
  kind: "refused" as const,
  reason: "external-writer-observed" as const,
});
const UNSUPPORTED = Object.freeze({
  kind: "refused" as const,
  reason: "unsupported-operation" as const,
});
const UNAVAILABLE = Object.freeze({
  kind: "refused" as const,
  reason: "adapter-unavailable" as const,
});

const MAX_OBSERVED_ENTRIES = 100_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function errorCode(error: unknown): string | undefined {
  return isRecord(error) && typeof error.code === "string" ? error.code : undefined;
}

function receipt(canonicalPath: string, savedVersion: string): InstallReceipt {
  return Object.freeze({ canonicalPath, savedVersion });
}

function partial(
  receipts: readonly InstallReceipt[],
  remaining: readonly string[],
): InstallationResult {
  return Object.freeze({
    kind: "partial",
    receipts: Object.freeze([...receipts]),
    remaining: Object.freeze([...remaining]),
  });
}

function installed(receipts: readonly InstallReceipt[]): InstallationResult {
  return Object.freeze({
    kind: "installed",
    receipts: Object.freeze([...receipts]),
  });
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await nodeOwnedDirectory.openPath(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY,
  );
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function belowRoot(path: string, root: string): boolean {
  const fromRoot = relative(root, path);
  return (
    fromRoot !== "" &&
    fromRoot !== ".." &&
    !fromRoot.startsWith(`..${sep}`) &&
    !isAbsolute(fromRoot)
  );
}

function confinedRootFor(lease: WorkspaceLease, physicalPath: string): string | null {
  const matches = lease.roots
    .map((root) => root.realPath)
    .filter((root) => physicalPath === root || belowRoot(physicalPath, root));
  return matches.length === 1 ? matches[0]! : null;
}

/**
 * Walk the lexical parent from the confined root. Existing components must be
 * real directories; a symlink or non-directory is a determined refusal.
 * Missing components are returned in root-to-leaf order for create-only mkdir.
 */
async function inspectConfinedDirectory(
  root: string,
  directory: string,
): Promise<
  | { readonly kind: "ready" }
  | { readonly kind: "missing"; readonly create: readonly string[] }
  | { readonly kind: "refuse" }
> {
  try {
    const rootStat = await lstat(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return { kind: "refuse" };
  } catch {
    return { kind: "refuse" };
  }
  if (directory === root) return { kind: "ready" };
  if (!belowRoot(directory, root)) return { kind: "refuse" };
  const relativePath = relative(root, directory);
  const segments = relativePath.split(sep);
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    return { kind: "refuse" };
  }
  const missing: string[] = [];
  let current = root;
  for (const segment of segments) {
    current = join(current, segment);
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory() || missing.length > 0) {
        return { kind: "refuse" };
      }
    } catch (error) {
      if (errorCode(error) !== "ENOENT") return { kind: "refuse" };
      missing.push(current);
    }
  }
  return missing.length === 0
    ? { kind: "ready" }
    : { kind: "missing", create: Object.freeze(missing) };
}

async function ensureConfinedDirectory(path: string, root: string): Promise<boolean> {
  if (!belowRoot(path, root)) return false;
  try {
    await mkdir(path);
  } catch (error) {
    if (errorCode(error) !== "EEXIST") return false;
  }
  try {
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !belowRoot(path, root)) return false;
  } catch {
    return false;
  }
  await syncDirectory(path);
  return true;
}

async function preflightParents(
  lease: WorkspaceLease,
  edits: readonly {
    readonly physicalPath: string;
    readonly operation: "create" | "replace" | "delete";
  }[],
): Promise<"ok" | "refuse"> {
  const toCreate: Array<{ readonly path: string; readonly root: string }> = [];
  const seen = new Set<string>();
  for (const edit of edits) {
    const root = confinedRootFor(lease, edit.physicalPath);
    if (root === null) return "refuse";
    const inspected = await inspectConfinedDirectory(root, dirname(edit.physicalPath));
    if (inspected.kind === "refuse") return "refuse";
    if (inspected.kind === "ready") continue;
    if (edit.operation !== "create") return "refuse";
    for (const path of inspected.create) {
      if (seen.has(path)) continue;
      seen.add(path);
      toCreate.push({ path, root });
    }
  }
  toCreate.sort((left, right) => {
    const depth = left.path.split(sep).length - right.path.split(sep).length;
    return depth !== 0 ? depth : left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
  });
  for (const { path, root } of toCreate) {
    if (!(await ensureConfinedDirectory(path, root))) return "refuse";
  }
  return "ok";
}

async function writeSiblingFile(physicalPath: string, bytes: Uint8Array): Promise<void> {
  const token = globalThis.crypto.randomUUID().replaceAll("-", "");
  const temporary = `${physicalPath}.${token}.install.tmp`;
  const directory = dirname(physicalPath);
  const handle = await open(temporary, "wx");
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, physicalPath);
  } catch (error) {
    try {
      await unlink(temporary);
    } catch {
      /* leftover temp must not mask rename failure */
    }
    throw error;
  }
  await syncDirectory(directory);
}

async function createExclusiveFile(physicalPath: string, bytes: Uint8Array): Promise<void> {
  const token = globalThis.crypto.randomUUID().replaceAll("-", "");
  const temporary = `${physicalPath}.${token}.install.tmp`;
  const directory = dirname(physicalPath);
  const handle = await open(temporary, "wx");
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  let publication: "linked" | "moved";
  try {
    const parent = await nodeOwnedDirectory.openPath(
      directory,
      constants.O_RDONLY | constants.O_DIRECTORY,
    );
    try {
      publication = await nodeOwnedDirectory.publishNoReplace(
        parent,
        basename(temporary),
        basename(physicalPath),
      );
    } finally {
      await parent.close();
    }
  } catch (error) {
    try {
      await unlink(temporary);
    } catch {
      /* leftover temp must not mask link failure */
    }
    throw error;
  }
  if (publication !== "moved") {
    try {
      await unlink(temporary);
    } catch {
      /* create is durable at the exclusive publication */
    }
  }
  await syncDirectory(directory);
}

async function deleteConfinedFile(physicalPath: string): Promise<void> {
  await unlink(physicalPath);
  await syncDirectory(dirname(physicalPath));
}
