import type { CompleteCanonicalProjectSourceV1 } from "@karst/atlas";
import {
  canonicalProjectContentAcknowledgement,
  type CompleteCanonicalProjectAssetsV1,
  type ProjectContentAcknowledgementV2,
} from "@karst/authoring/project-session";
import type { CapturedProjectWorkspace, ProjectSourceStores } from "./bootstrap.js";

function sameFiles(
  left: readonly { readonly path: string; readonly bytes: Uint8Array }[],
  right: readonly { readonly path: string; readonly bytes: Uint8Array }[],
): boolean {
  const files = new Map(right.map((file) => [file.path, file.bytes]));
  return (
    left.length === right.length &&
    left.every((file) => {
      const other = files.get(file.path);
      return other !== undefined && Buffer.from(file.bytes).equals(other);
    })
  );
}

/** A new admission acknowledges its exact captured bytes, never an old compiler's executable facts. */
export async function acknowledgeUpgradedProjectSource(
  stores: Pick<ProjectSourceStores, "acknowledgements" | "blobs" | "snapshotter">,
  capture: CapturedProjectWorkspace,
  accepted: {
    readonly head: ProjectContentAcknowledgementV2["head"];
    readonly source: CompleteCanonicalProjectSourceV1;
    readonly assets: CompleteCanonicalProjectAssetsV1;
  },
  signal: AbortSignal,
): Promise<void> {
  if (
    !sameFiles(capture.source.files, accepted.source.files) ||
    !sameFiles(capture.assets.assets, accepted.assets.assets)
  ) {
    throw new Error(
      "workspace differs from the upgraded revision; source files have been preserved",
    );
  }
  const revision = capture.revision;
  if (revision.watchCursors.length !== 1)
    throw new Error("upgrade capture has no exact observation cursor");
  const prior = await stores.acknowledgements.load(revision.ref.attachmentId);
  const priorSources = new Map(prior?.sources.map((source) => [source.canonicalPath, source]));
  const sources = await Promise.all(
    revision.sources.map(async (source) => {
      const stored = await stores.blobs.put(source.bytes);
      if (stored.contentHash !== source.contentHash)
        throw new Error("upgrade source blob changed identity");
      const previous = priorSources.get(source.canonicalPath);
      return {
        canonicalPath: source.canonicalPath,
        contentHash: source.contentHash,
        blobRef: stored.blobRef,
        ...(previous?.contentHash === source.contentHash &&
        previous.origin !== undefined &&
        previous.generationTier !== undefined
          ? { origin: previous.origin, generationTier: previous.generationTier }
          : { origin: "end-user" as const, generationTier: "end-user" as const }),
      };
    }),
  );
  const assets = await Promise.all(
    revision.assets.map(async (asset) => ({
      path: asset.path,
      contentId: asset.contentId,
      byteLength: asset.byteLength,
      mimeType: asset.mimeType,
      blobRef: (await stores.blobs.put(asset.bytes)).blobRef,
    })),
  );
  const current = await stores.snapshotter.verifyCurrent(revision, signal);
  if (current.outcome.kind !== "current")
    throw new Error("workspace changed during upgrade; source files have been preserved");
  const cursor = revision.watchCursors[0]!;
  const next = canonicalProjectContentAcknowledgement({
    revision: 2,
    attachmentId: revision.ref.attachmentId,
    workspace: revision.ref,
    head: accepted.head,
    sources,
    assets,
    observationProof: { adapter: cursor.adapter, cursor: cursor.cursor },
  });
  const advanced = await stores.acknowledgements.advance(prior, next);
  if (advanced.kind !== "advanced")
    throw new Error(`upgrade source acknowledgement: ${advanced.kind}`);
}
