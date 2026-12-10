/**
 * Asset Change: one project asset created or replaced, beside Source Change in a `project-source`
 * request. The asset is checked as every saved asset is (`savedProjectAssetV1`: path roster,
 * suffix-to-bytes media type, per-file size) and confined, as capture is, to `src/` and `public/`;
 * the gate's own admission runs after it.
 */

import { uvarint } from "@karst/crypto";

import {
  CanonicalReader,
  concatBytes,
  exactByteRecord,
  immutableByteRecordSharing,
  lengthPrefixedBytes,
  lengthPrefixedText,
  ownedBytes,
  sameBytes,
} from "./project-preparation-codec-internal.js";
import {
  projectAssetContentIdV1,
  savedProjectAssetV1,
  type ProjectAssetContentIdV1,
} from "./project-preparation-foundation.js";
import { PROJECT_ASSET_LIMITS_V2 } from "@karst/nf-transform/project-asset-roster";
import { decodeSourceChangeV1, type SourceChangeV1 } from "./project-source-change.js";

export const ASSET_CHANGE_KIND_V1 = "asset-change" as const;
export const ASSET_CHANGE_VERSION_V1 = 1 as const;

/** Create `path` with `bytes`, or replace the asset there. */
export interface AssetChangeV1 {
  readonly kind: typeof ASSET_CHANGE_KIND_V1;
  readonly version: typeof ASSET_CHANGE_VERSION_V1;
  readonly path: string;
  readonly bytes: Uint8Array;
}

const ASSET_CHANGE_DOMAIN_V1 = "asset-change-v1";

/**
 * Own one asset change; throws as `savedProjectAssetV1` does on a path or bytes it refuses, and on a
 * path outside `src/` and `public/`, the only roots capture reads and the installer writes.
 */
export function canonicalAssetChangeV1(value: unknown): AssetChangeV1 {
  const record = exactByteRecord(value, "asset change", ["kind", "version", "path", "bytes"]);
  if (record.kind !== ASSET_CHANGE_KIND_V1)
    throw new TypeError("asset change kind must be asset-change");
  if (record.version !== ASSET_CHANGE_VERSION_V1)
    throw new TypeError("asset change version must be 1");
  if (typeof record.path !== "string") throw new TypeError("asset change path must be text");
  const asset = savedProjectAssetV1(record.path, ownedBytes(record.bytes, "asset change bytes"));
  if (!asset.path.startsWith("src/") && !asset.path.startsWith("public/"))
    throw new TypeError(`asset change path ${asset.path} is outside src/ and public/`);
  return immutableByteRecordSharing(
    { kind: ASSET_CHANGE_KIND_V1, version: ASSET_CHANGE_VERSION_V1, path: asset.path },
    asset,
  );
}

/** The content id of the asset the change writes. */
export function assetChangeContentIdV1(change: AssetChangeV1): ProjectAssetContentIdV1 {
  return projectAssetContentIdV1(change.bytes);
}

export function encodeAssetChangeV1(value: unknown): Uint8Array {
  const canonical = canonicalAssetChangeV1(value);
  return concatBytes([
    lengthPrefixedText(ASSET_CHANGE_DOMAIN_V1),
    uvarint(ASSET_CHANGE_VERSION_V1),
    lengthPrefixedText(canonical.path),
    lengthPrefixedBytes(canonical.bytes),
  ]);
}

export function decodeAssetChangeV1(bytesValue: Uint8Array): AssetChangeV1 {
  const bytes = ownedBytes(bytesValue, "asset change bytes");
  const reader = new CanonicalReader(bytes, "asset change");
  if (reader.readText("domain") !== ASSET_CHANGE_DOMAIN_V1)
    throw new TypeError("asset change domain is invalid");
  if (reader.readUvarint("version", ASSET_CHANGE_VERSION_V1) !== ASSET_CHANGE_VERSION_V1)
    throw new TypeError("asset change version must be 1");
  const path = reader.readText("path");
  const assetBytes = reader.readBytes("bytes", PROJECT_ASSET_LIMITS_V2.fileBytes);
  reader.finish();
  const canonical = canonicalAssetChangeV1({
    kind: ASSET_CHANGE_KIND_V1,
    version: ASSET_CHANGE_VERSION_V1,
    path,
    bytes: assetBytes,
  });
  if (!sameBytes(encodeAssetChangeV1(canonical), bytes))
    throw new TypeError("asset change is noncanonical");
  return canonical;
}

/** A Source Change's or an Asset Change's encoding, by the domain it starts with. */
export function decodeProjectChangeOperationV1(bytes: Uint8Array): SourceChangeV1 | AssetChangeV1 {
  const domain = new CanonicalReader(bytes, "project change operation").readText("domain");
  return domain === ASSET_CHANGE_DOMAIN_V1
    ? decodeAssetChangeV1(bytes)
    : decodeSourceChangeV1(bytes);
}
