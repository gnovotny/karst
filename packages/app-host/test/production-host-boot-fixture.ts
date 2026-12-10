import { base64Of, ed25519Generate, ed25519Sign, formatEd25519Key } from "@karst/crypto";
import type { ActivationInput } from "@karst/db/shape";
import {
  productionHostBootPayloadBytes,
  type ProductionHostBootIdentityV1,
  type SignedProductionHostBootEnvelopeV4,
} from "../src/production-host-boot.js";

const keys = ed25519Generate();

export const TEST_PRODUCTION_HOST_VERIFICATION_KEY = formatEd25519Key(keys.publicKey);

/** The boot envelope seal of `payload` under the raw ed25519 seed `secretKey`. */
export function productionHostBootSeal(
  secretKey: Uint8Array,
  payload: unknown,
): `ed25519:${string}` {
  return `ed25519:${base64Of(ed25519Sign(secretKey, productionHostBootPayloadBytes(payload)), true)}`;
}

export const TEST_PRODUCTION_HOST_LAUNCH: ProductionHostBootIdentityV1 = Object.freeze({
  token: "a".repeat(32),
  generation: 1,
  manifestDigest: `b3:${"d".repeat(32)}`,
});

export const TEST_PRODUCTION_HOST_PUBLICATION = Object.freeze({
  publicationRef: `pp1_b3:${"a".repeat(32)}`,
  publicationDigest: `b3:${"b".repeat(32)}`,
  artifactDigest: `b3:${"c".repeat(32)}` as const,
  releaseImageId: `b3:${"d".repeat(32)}`,
});

export function signedProductionHostBootEnvelope(
  input: ActivationInput,
  launch: ProductionHostBootIdentityV1 = TEST_PRODUCTION_HOST_LAUNCH,
): SignedProductionHostBootEnvelopeV4 {
  const payload = Object.freeze({
    projectShapeActivationInput: input,
    artifactPins: null,
    launch,
    publication: TEST_PRODUCTION_HOST_PUBLICATION,
  });
  return Object.freeze({
    revision: 4,
    payload,
    seal: productionHostBootSeal(keys.secretKey, payload),
  });
}
