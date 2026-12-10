import { canonicalPublicationJson } from "../../src/publication-receipt.js";
import type { ProjectPublishedFileDescriptor, projectServingContractArtifact } from "../../src/publication-store.js";

/** A block row: `[storageKey, servedPath or null when it is "/" + storageKey, role, encoding, digest, byteLength]`. */
type DescriptorRow = [string, string | null, string, string, string, number];
type DescriptorBlock = { kind: string; revision: number; value: { prefix: number; files: ProjectPublishedFileDescriptor[] } };

/** Inspect the producer's retained descriptor blocks without loading any published file body; rows read as descriptors. */
export function servingContractBlocks(serving: Awaited<ReturnType<typeof projectServingContractArtifact>>) {
  const envelope = JSON.parse(new TextDecoder().decode(serving.publication.bytes));
  const ids: string[] = envelope.value.publication.material.descriptorBlockIds;
  return ids.map((id) => {
    const piece = serving.pieces.find((piece) => piece.id === id)!;
    const stored = JSON.parse(new TextDecoder().decode(piece.bytes)) as {
      kind: string; revision: number; value: { prefix: number; files: DescriptorRow[] };
    };
    const files = stored.value.files.map(([storageKey, servedPath, role, encoding, digest, byteLength]) => ({
      storageKey, servedPath: servedPath ?? `/${storageKey}`, role, encoding, digest, byteLength,
    }) as ProjectPublishedFileDescriptor);
    const block: DescriptorBlock = { ...stored, value: { prefix: stored.value.prefix, files } };
    return { ...piece, block };
  });
}

/** The canonical text of a block whose files are descriptors, as the producer writes it. */
export function encodedServingContractBlock(block: DescriptorBlock): string {
  return canonicalPublicationJson({
    ...block,
    value: {
      prefix: block.value.prefix,
      files: block.value.files.map((file) => [
        file.storageKey,
        file.servedPath === `/${file.storageKey}` ? null : file.servedPath,
        file.role,
        file.encoding,
        file.digest,
        file.byteLength,
      ]),
    },
  });
}

export function servingContractDescriptors(serving: Awaited<ReturnType<typeof projectServingContractArtifact>>) {
  return servingContractBlocks(serving).flatMap(({ block }) => block.value.files)
    .sort((a, b) => a.storageKey < b.storageKey ? -1 : a.storageKey > b.storageKey ? 1 : 0);
}
