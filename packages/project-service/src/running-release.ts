import { hashCanonicalId, lengthPrefixedBytes, lengthPrefixedUtf8 } from "@karst/crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The running release's metadata. Bundled release chunks sit in `dist/`, one level below it. */
function runningReleaseMetadataPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "release-metadata.json");
}

const RELEASE_METADATA_DOMAIN = "release-metadata-v1";

/** One read of a release's metadata: its bytes and their digest, which names that release. */
export interface ReleaseMetadataV1 {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly digest: `b3:${string}`;
}

/** Reads and digests one release's metadata; the running release's by default. Throws when unreadable. */
export function readReleaseMetadataV1(
  path: string = runningReleaseMetadataPath(),
): ReleaseMetadataV1 {
  const bytes = readFileSync(path);
  const domain = lengthPrefixedUtf8(RELEASE_METADATA_DOMAIN);
  const payload = lengthPrefixedBytes(bytes);
  const preimage = new Uint8Array(domain.length + payload.length);
  preimage.set(domain);
  preimage.set(payload, domain.length);
  return Object.freeze({ path, bytes, digest: hashCanonicalId("b3:", preimage) });
}

/**
 * The running release, or `undefined` when running from source (no release metadata). A process
 * reads it once where it acquires its installed authority and passes the value on.
 */
export function readRunningReleaseV1(): ReleaseMetadataV1 | undefined {
  try {
    return readReleaseMetadataV1();
  } catch {
    return undefined;
  }
}
