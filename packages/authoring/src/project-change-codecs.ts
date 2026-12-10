/** Pure final Project Change ownership and basis binding. */
import {
  ownArray,
  ownCorrespondenceHint,
  ownRecord,
  type BoundProjectChange,
  type ProjectChange,
  type ProjectSnapshot,
} from "./project-authoring-wire-contracts.js";
import { canonicalSourceChangeV1 } from "./project-source-change.js";
import { ASSET_CHANGE_KIND_V1, canonicalAssetChangeV1 } from "./project-asset-change.js";
import { decodeProjectSnapshotV3, encodeProjectSnapshotV3 } from "./project-revision-codecs.js";

function ownFinalSnapshot(value: unknown): ProjectSnapshot {
  return decodeProjectSnapshotV3(encodeProjectSnapshotV3(value));
}

/** Own and normalize one final Project Change without resolving a live basis. */
export function canonicalProjectChange(value: unknown): ProjectChange {
  const row = ownRecord(
    value,
    ["kind", "version", "basis"],
    ["changes", "correspondence", "originMaps", "path", "bytes"],
    "change",
  );
  const basis = row.basis === "current" ? "current" : ownFinalSnapshot(row.basis);
  const correspondence =
    row.correspondence === undefined
      ? undefined
      : ownArray(row.correspondence, "change.correspondence", ownCorrespondenceHint);

  if (row.kind === ASSET_CHANGE_KIND_V1) {
    // An asset change replaces without an expected hash, so it binds an exact basis only.
    if (basis === "current") throw new TypeError("change.basis current permits source changes");
    const exact = ownRecord(value, ["kind", "version", "basis", "path", "bytes"], [], "change");
    const asset = canonicalAssetChangeV1({
      kind: exact.kind,
      version: exact.version,
      path: exact.path,
      bytes: exact.bytes,
    });
    return Object.freeze({
      basis,
      kind: asset.kind,
      version: asset.version,
      path: asset.path,
      bytes: asset.bytes,
    });
  }
  if (row.kind !== "source-change") {
    throw new TypeError("change.kind is not an implemented Project Change variant");
  }
  const exact = ownRecord(
    value,
    ["kind", "version", "basis", "changes"],
    ["correspondence", "originMaps"],
    "change",
  );
  const operation = canonicalSourceChangeV1({
    kind: exact.kind,
    version: exact.version,
    changes: exact.changes,
    ...(exact.originMaps === undefined ? {} : { originMaps: exact.originMaps }),
  });
  if (
    basis === "current" &&
    operation.changes.some((change) => change.operation !== "create-source-unit")
  ) {
    throw new TypeError("change.basis current permits create-only source changes");
  }
  return Object.freeze({
    basis,
    ...operation,
    ...(correspondence === undefined ? {} : { correspondence }),
  });
}

/** Replace `basis: "current"` once at the host boundary and retain an immutable exact basis. */
export function bindProjectChange(value: unknown, current: ProjectSnapshot): BoundProjectChange {
  const change = canonicalProjectChange(value);
  const basis = change.basis === "current" ? ownFinalSnapshot(current) : change.basis;
  return Object.freeze({ ...change, basis }) as BoundProjectChange;
}
