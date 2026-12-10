import { isCanonicalId } from "@karst/crypto";
import type { Manifest } from "./artifact-image.js";
import {
  ARTIFACT_PIECE_KEY,
  ARTIFACT_TEXT_KEY,
  artifactPieceNestedIds,
  artifactPieceOf,
  canonicalProjectFilePieceOf,
  artifactPieceReferenceJson,
  canonicalArtifactJson,
  decodeArtifactJsonValue,
  moduleStatementPieceValues,
  type AcceptedServerArtifactPiece,
} from "./accepted-artifact-pieces.js";

/**
 * Shared JSON/text pieces used by the accepted artifact and its served routes index: each
 * canonical-project module statement, route, entity, operation row and collection fact.
 */
export function servedManifestPieceKey(id: string): string {
  if (!isCanonicalId("b3:", id)) throw new TypeError("served manifest piece id is invalid");
  return `manifest-parts/${id.slice(3)}.bin`;
}

export function encodeServedManifest(manifest: Manifest): {
  readonly bytes: Uint8Array;
  readonly pieces: readonly AcceptedServerArtifactPiece[];
} {
  const references = new Map<object, string>();
  const pieces = new Map<string, AcceptedServerArtifactPiece>();
  for (const row of [
    ...(manifest.canonicalProject?.files ?? []).flatMap((file) =>
      moduleStatementPieceValues(file.module),
    ),
    ...manifest.routes,
    ...(manifest.entities ?? []),
    ...(manifest.serverOperations ?? []),
    ...Object.values(manifest.serverCollectionFacts?.collections ?? {}),
    ...(manifest.serverCollectionFacts?.relationPaths ?? []),
    ...(manifest.serverCollectionFacts?.nativeExports ?? []),
  ]) {
    const piece = artifactPieceOf(row);
    references.set(row, artifactPieceReferenceJson(piece));
    pieces.set(piece.id, piece);
  }
  // A file is a piece naming its statements' pieces, shared with the accepted artifact's.
  for (const file of manifest.canonicalProject?.files ?? []) {
    const piece = canonicalProjectFilePieceOf(file, artifactPieceOf);
    references.set(file, artifactPieceReferenceJson(piece));
    pieces.set(piece.id, piece);
  }
  return {
    bytes: new TextEncoder().encode(canonicalArtifactJson(manifest, references)),
    pieces: Object.freeze([...pieces.values()]),
  };
}

/**
 * Resolve only named bodies; canonical re-encoding refuses inline bodies. It does not refuse a
 * reference to a named piece moved, repeated or reordered within the manifest, nor recompute NF
 * content ids: the bytes come from accepted history, which admission checked at encode.
 */
export async function decodeServedManifest(
  bytes: Uint8Array,
  read: (key: string) => Promise<Uint8Array>,
): Promise<{ readonly value: unknown; readonly pieces: readonly AcceptedServerArtifactPiece[] }> {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const parsed: unknown = JSON.parse(text);
  const ids = new Set<`b3:${string}`>();
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const row = value as Record<string, unknown>;
    const keys = Object.keys(row);
    if (keys.length === 1 && [ARTIFACT_PIECE_KEY, ARTIFACT_TEXT_KEY].includes(keys[0]!)) {
      const id = row[keys[0]!];
      if (typeof id !== "string" || !isCanonicalId("b3:", id))
        throw new TypeError("served manifest piece id is invalid");
      ids.add(id as `b3:${string}`);
      return;
    }
    Object.values(row).forEach(visit);
  };
  visit(parsed);
  // A file piece names its statements' pieces: read each level until no new id appears.
  const byId = new Map<string, Uint8Array>();
  let pending = [...ids];
  while (pending.length > 0) {
    const read_ = await Promise.all(
      pending.map(async (id) => ({ id, bytes: await read(servedManifestPieceKey(id)) })),
    );
    pending = [];
    for (const piece of read_) {
      byId.set(piece.id, piece.bytes);
      for (const nested of artifactPieceNestedIds(piece.bytes))
        if (!byId.has(nested) && !pending.includes(nested)) pending.push(nested);
    }
  }
  const value = decodeArtifactJsonValue(parsed, (id) => byId.get(id));
  const encoded = encodeServedManifest(value as Manifest);
  if (new TextDecoder().decode(encoded.bytes) !== text)
    throw new TypeError("served manifest is not canonical");
  // Writer reference order, independently of canonical object-key traversal order.
  return { value, pieces: encoded.pieces };
}
