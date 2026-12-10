import { constants } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { OwnedDirectory } from "@karst/os";
import type { CompleteCanonicalProjectSourceV1 } from "@karst/atlas";
import {
  createPortableSavedWorkspaceSnapshotterV2,
  createProcessWorkspaceLeaseManager,
  FsAttachmentMetadataStore,
  FsProjectContentAcknowledgementStore,
  FsProjectContentBlobStore,
  nodeAttachmentMetadataFileSystem,
  nodeSourceAcknowledgementFileSystem,
  nodeSourceBlobFileSystem,
  nodeWorkspaceReadFs,
  type NativeWorkspaceCaptureWorkV2,
  type NativeWorkspaceSnapshotterV2,
  type WorkspaceLease,
} from "@karst/authoring/project-workspace";
import {
  isSelectedSavedProjectSourcePathV2,
  type CompleteCanonicalProjectAssetsV1,
  type ObservationGapReasonV2,
  type ProjectContentAcknowledgementStore,
  type SavedWorkspaceRevisionV2,
} from "@karst/authoring/project-session";
import type { ProjectContentBlobStore } from "@karst/authoring/project-workspace";
import { entryModuleForConfiguration } from "./definition.js";
import { readProjectDependencyFiles } from "./dependency-files.js";
import { bootstrapFailed } from "./diagnostics.js";
import type { ValidatedProjectRoot } from "./project-root.js";

export const PROJECT_SOURCE_ATTACHMENT_ID = "project-source";

/** One capture/acknowledgement owner for opening and the final native binding. */
export interface ProjectSourceStores {
  readonly lease: WorkspaceLease;
  readonly acknowledgements: ProjectContentAcknowledgementStore;
  readonly blobs: ProjectContentBlobStore;
  readonly snapshotter: NativeWorkspaceSnapshotterV2;
  close(): Promise<void>;
}

export interface CapturedProjectWorkspace {
  readonly revision: SavedWorkspaceRevisionV2;
  readonly source: CompleteCanonicalProjectSourceV1;
  readonly assets: CompleteCanonicalProjectAssetsV1;
  readonly work: NativeWorkspaceCaptureWorkV2;
  readonly observationGap?: ObservationGapReasonV2;
}

export async function openProjectSourceStores(
  project: ValidatedProjectRoot,
  browserDirectoryPort?: Pick<OwnedDirectory, "openPath">,
): Promise<ProjectSourceStores> {
  const stateDir = join(project.karstDirectory, "state", "source");
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await mkdir(join(project.root, "public"), { recursive: true });
  // The browser profile selects its owned-directory port at composition time. These stores
  // still sync file bytes; only directory handles need Edge's measured EISDIR treatment.
  const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  const blobFs =
    browserDirectoryPort === undefined
      ? undefined
      : {
          ...nodeSourceBlobFileSystem,
          open: (path: string, flags: "r" | "wx") =>
            flags === "r"
              ? browserDirectoryPort.openPath(path, directoryFlags)
              : nodeSourceBlobFileSystem.open(path, flags),
        };
  const acknowledgementFs =
    browserDirectoryPort === undefined
      ? undefined
      : {
          ...nodeSourceAcknowledgementFileSystem,
          open: (path: string, flags: "r" | "wx") =>
            flags === "r"
              ? browserDirectoryPort.openPath(path, directoryFlags)
              : nodeSourceAcknowledgementFileSystem.open(path, flags),
        };
  const metadataFs =
    browserDirectoryPort === undefined
      ? undefined
      : {
          ...nodeAttachmentMetadataFileSystem,
          open: (path: string, flags: "r" | "w") =>
            flags === "r"
              ? browserDirectoryPort.openPath(path, directoryFlags)
              : nodeAttachmentMetadataFileSystem.open(path, flags),
        };
  const blobs = new FsProjectContentBlobStore(stateDir, blobFs);
  const acknowledgements = new FsProjectContentAcknowledgementStore(
    stateDir,
    blobs,
    acknowledgementFs,
  );
  const manager = createProcessWorkspaceLeaseManager({
    metadata: new FsAttachmentMetadataStore(stateDir, metadataFs),
    pathFs: nodeWorkspaceReadFs,
    mintToken: () => "projectsrc",
  });
  const acquired = await manager.acquire({
    attachmentId: PROJECT_SOURCE_ATTACHMENT_ID,
    roots: [
      { physicalPath: join(project.root, "src"), projectPathPrefix: "src" },
      { physicalPath: join(project.root, "public"), projectPathPrefix: "public" },
    ],
    machineOwnedPaths: [project.karstDirectory],
  });
  if (acquired.kind !== "acquired") {
    throw bootstrapFailed(
      join(project.root, "src"),
      "capture-failed",
      `workspace lease refused (${acquired.reason})`,
    );
  }
  const snapshotter = createPortableSavedWorkspaceSnapshotterV2({ lease: acquired.lease });
  let closePromise: Promise<void> | undefined;
  return Object.freeze({
    lease: acquired.lease,
    acknowledgements,
    blobs,
    snapshotter,
    close() {
      closePromise ??= (async () => {
        try {
          await snapshotter.close();
        } finally {
          await acquired.lease.release();
        }
      })();
      return closePromise;
    },
  });
}

/**
 * The one source-kind rule for a canonical source file: `.css` is a stylesheet,
 * `.ts` and `.tsx` are modules, and any other path is outside the closed source
 * roster and refuses rather than becoming a module.
 */
export function projectSourceFileKind(path: string): "module" | "stylesheet" {
  if (!isSelectedSavedProjectSourcePathV2(path)) {
    throw new TypeError(`unsupported project source path ${JSON.stringify(path)}`);
  }
  return path.endsWith(".css") ? "stylesheet" : "module";
}

/** Capture exact project input bytes; admission belongs to the final authoring host. */
export async function captureProjectWorkspace(
  project: ValidatedProjectRoot,
  stores: Pick<ProjectSourceStores, "snapshotter">,
): Promise<CapturedProjectWorkspace> {
  const captured = await stores.snapshotter.captureSavedRevision(new AbortController().signal);
  const outcome = captured.outcome;
  if (outcome.kind !== "captured" && outcome.kind !== "observation-gap") {
    throw bootstrapFailed(
      join(project.root, "src"),
      outcome.kind === "transient-failure" && outcome.reason === "unstable-snapshot"
        ? "capture-unstable"
        : "capture-failed",
      `stable project-content capture was ${outcome.kind}`,
      outcome.kind === "held" ? outcome.diagnostics : undefined,
    );
  }
  const revision = outcome.kind === "captured" ? outcome.revision : outcome.current;
  const entry = entryModuleForConfiguration(project.configuration);
  if (!revision.sources.some((file) => file.canonicalPath === entry)) {
    throw bootstrapFailed(
      join(project.root, entry),
      "entry-module-missing",
      `scaffolded project must contain ${entry}`,
    );
  }
  return Object.freeze({
    revision,
    ...(outcome.kind === "observation-gap" ? { observationGap: outcome.reason } : {}),
    source: Object.freeze({
      revision: 1 as const,
      files: Object.freeze(
        revision.sources.map((file) =>
          Object.freeze({
            path: file.canonicalPath,
            kind: projectSourceFileKind(file.canonicalPath),
            bytes: Uint8Array.from(file.bytes),
          }),
        ),
      ),
      // The workspace observes authored files only; dependency files are read from the folder.
      dependencies: await readProjectDependencyFiles(project.root),
    }),
    assets: Object.freeze({
      revision: 1 as const,
      assets: Object.freeze(
        revision.assets.map((asset) =>
          Object.freeze({
            path: asset.path,
            bytes: Uint8Array.from(asset.bytes),
          }),
        ),
      ),
    }),
    work: captured.work,
  });
}
