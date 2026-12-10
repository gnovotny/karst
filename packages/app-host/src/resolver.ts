/**
 * Named resolver seam (`60-behavior-as-of-t.md` §9):
 * `resolve(versionRef) → materialized artifact set`. Cache only; retention
 * refuse is `canPin`, never here. Serving overlay sits on top; replay never
 * consults it.
 */
import type { ArtifactPins } from "./artifact.js";
import type { FsArtifactStore } from "./artifact-store.js";
import {
  admitSelectedArtifactForServing,
  type AdmittedSelectedArtifact,
} from "./selected-artifact-admission.js";

export interface VersionResolver {
  /**
   * Materialize `v`'s ADMITTED artifact. Throws the store's coded KST_VERSION_NOT_FOUND when
   * unknown, and the admission error (KST_ARTIFACT_COLLECTIONS_INVALID/KST_ARGS_SCHEMA_INVALID/KST_PREVIEW_ASSET_NOT_FOUND/KST_PREVIEW_ARTIFACT_INVALID) when the
   * published artifact fails `admitPreviewArtifact` — resolution is the
   * admission fence, so a policy naming an inadmissible
   * version refuses at admission, never later at warm.
   */
  resolve(v: string): Promise<AdmittedSelectedArtifact>;
}

/** The production resolver: the content-addressed store + admission, tenant-scoped. */
export function storeResolver(
  store: FsArtifactStore,
  tenantId: string,
  artifactPins?: ArtifactPins,
): VersionResolver {
  return {
    resolve: async (v) => {
      const selected = await store.getImage(tenantId, v);
      return admitSelectedArtifactForServing({
        artifact: selected.artifact,
        authority: {
          releaseImageId: selected.releaseImageId,
          ...(artifactPins === undefined ? {} : { artifactPins }),
        },
      });
    },
  };
}
