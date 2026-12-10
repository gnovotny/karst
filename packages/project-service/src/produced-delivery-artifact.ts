import { bindContentIdToBytes } from "@karst/atlas";
import {
  isAuthenticServerOperationClaimOwnerV1,
  type ServerOperationClaimOwnerV1,
} from "@karst/authoring/project-session";

/**
 * Delivery artifacts whose bytes and content id this process's own producer computed together:
 * the server artifact's claim owner encodes, admits and hashes it once per edit. A same-process
 * reader reuses them as they are instead of copying and hashing them again;
 * bytes read from storage are not in this set.
 */
const PRODUCED = new WeakSet<object>();

/**
 * The delivery artifact of an authentic server claim owner, without copying or hashing its bytes.
 * Neither the owner nor any reader writes those bytes: the claim owner hands them out only as its
 * artifact's identity-bearing encoding, and every consumer reads them.
 */
export function producedDeliveryArtifactV2(
  owner: ServerOperationClaimOwnerV1,
): Readonly<{ readonly id: `b3:${string}`; readonly bytes: Uint8Array }> {
  if (!isAuthenticServerOperationClaimOwnerV1(owner)) {
    throw new TypeError("produced delivery artifact requires an authentic server claim owner");
  }
  // The owner hashed exactly this array to its authority id.
  bindContentIdToBytes(owner.artifactBytes, owner.artifactAuthorityId);
  const artifact = Object.freeze({ id: owner.artifactAuthorityId, bytes: owner.artifactBytes });
  PRODUCED.add(artifact);
  return artifact;
}

export function isProducedDeliveryArtifactV2(artifact: object): boolean {
  return PRODUCED.has(artifact);
}
