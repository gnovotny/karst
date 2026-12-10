/** History-issued target material. Installation consumes admitted roots and copies changed bytes only. */
import { enumerateProjectSource, type ProjectSourceTreeV1 } from "@karst/atlas";
import type {
  AcceptedProjectRevisionV3,
  ProjectDeliveryIntentV4,
} from "../project-revision-values.js";
import type { SavedProjectAssetV1 } from "../project-preparation-foundation.js";

const ISSUED: unique symbol = Symbol("AcceptedNativeInstallationMaterialV1");
export interface AcceptedNativeInstallationMaterialV1 {
  readonly [ISSUED]: true;
}
interface InstallationValueV1 {
  readonly accepted: AcceptedProjectRevisionV3;
  readonly deliveryIntent: ProjectDeliveryIntentV4;
  readonly sources: readonly Readonly<{ path: string; contentHash: `b3:${string}` }>[];
  readonly assets: readonly Readonly<
    Pick<SavedProjectAssetV1, "path" | "contentId" | "byteLength" | "mimeType">
  >[];
  sourceBytes(path: string): Uint8Array;
  assetBytes(path: string): Uint8Array;
}
/** Each value is built on its first read: only a folder-sourced installation reads one. */
const VALUES = new WeakMap<AcceptedNativeInstallationMaterialV1, () => InstallationValueV1>();

/** Called only when history has resolved the exact accepted source/asset closure. */
export function issueAcceptedNativeInstallationMaterialV1(
  input: Readonly<{
    accepted: AcceptedProjectRevisionV3;
    deliveryIntent: ProjectDeliveryIntentV4;
    sourceTree: ProjectSourceTreeV1;
    /** The content hash of an authored leaf of `sourceTree`. */
    sourceHash: (leaf: { readonly path: string; readonly contentId: string }) => `b3:${string}`;
    assetManifestId: string;
    assets: readonly SavedProjectAssetV1[];
  }>,
): AcceptedNativeInstallationMaterialV1 {
  if (
    input.accepted.sourceManifestId !== input.sourceTree.manifest.manifestId ||
    input.accepted.projectAssetManifestId !== input.assetManifestId ||
    input.accepted.deliveryIntentId !== input.deliveryIntent.intentId ||
    input.deliveryIntent.sourceManifestId !== input.accepted.sourceManifestId ||
    input.deliveryIntent.projectAssetManifestId !== input.accepted.projectAssetManifestId
  ) {
    throw new TypeError("accepted installation material does not bind its retained manifests");
  }
  let value: InstallationValueV1 | undefined;
  const build = (): InstallationValueV1 => {
    const sourceFiles = new Map(input.sourceTree.source.files.map((row) => [row.path, row]));
    const assetFiles = new Map(input.assets.map((row) => [row.path, row]));
    const sources = Object.freeze(
      enumerateProjectSource(input.sourceTree).map((row) => {
        if (!sourceFiles.has(row.path))
          throw new TypeError("accepted installation source is unavailable");
        return Object.freeze({ path: row.path, contentHash: input.sourceHash(row) });
      }),
    );
    const assets = Object.freeze(
      input.assets.map(({ path, contentId, byteLength, mimeType }) =>
        Object.freeze({ path, contentId, byteLength, mimeType }),
      ),
    );
    return Object.freeze({
      accepted: input.accepted,
      deliveryIntent: input.deliveryIntent,
      sources,
      assets,
      sourceBytes(path: string) {
        const file = sourceFiles.get(path);
        if (file === undefined) throw new TypeError("accepted installation source is unavailable");
        return file.bytes.slice();
      },
      assetBytes(path: string) {
        const file = assetFiles.get(path);
        if (file === undefined) throw new TypeError("accepted installation asset is unavailable");
        return file.bytes.slice();
      },
    });
  };
  const material = Object.freeze({ [ISSUED]: true as const });
  VALUES.set(material, () => (value ??= build()));
  return material;
}

export function acceptedNativeInstallationMaterialOfV1(
  value: AcceptedNativeInstallationMaterialV1,
): InstallationValueV1 {
  const material = VALUES.get(value);
  if (material === undefined)
    throw new TypeError("accepted installation requires history-issued material");
  return material();
}
