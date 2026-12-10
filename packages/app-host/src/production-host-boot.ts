import {
  ed25519Verify,
  hashCanonicalId,
  isCanonicalId,
  parseEd25519Key,
  utf8Bytes,
} from "@karst/crypto";
import { isReleaseImageId } from "@karst/atlas";
import type { ActivationInput } from "@karst/db/shape";
import { ownShapeRowRules, type ShapeRowRule } from "@karst/db/shape/misfits";
import { ownShapeRenames, type ShapeRename } from "@karst/db/shape/renames";

/** The rule validator every strict `ActivationInput` owner applies. */
export { ownShapeRenames, ownShapeRowRules, type ShapeRename, type ShapeRowRule };
import type { ArtifactPins } from "./artifact.js";

export interface ProductionHostBootIdentityV1 {
  readonly token: string;
  readonly generation: number;
  readonly manifestDigest: string;
}

export interface ProductionHostBootPublicationV1 {
  readonly publicationRef: string;
  readonly publicationDigest: string;
  readonly artifactDigest: `b3:${string}`;
  readonly releaseImageId: string;
  /**
   * Content id of the server successor message delivered beside the artifact: the record
   * and units of the image's interpreted server code. ABSENT when the activation carries none.
   */
  readonly serverSuccessorDigest?: `b3:${string}`;
}

export interface ProductionHostPublicationRecordV4 extends ProductionHostBootPublicationV1 {
  readonly revision: 4;
  readonly versionId: string;
}

export interface SignedProductionHostBootEnvelopeV4 {
  readonly revision: 4;
  readonly payload: Readonly<{
    readonly projectShapeActivationInput: ActivationInput;
    readonly artifactPins: ArtifactPins | null;
    readonly launch: ProductionHostBootIdentityV1;
    readonly publication: ProductionHostBootPublicationV1;
  }>;
  /** `ed25519:<base64url>`, unpadded, of the 64-byte signature over `productionHostBootPayloadBytes(payload)`. */
  readonly seal: `ed25519:${string}`;
}

/** The one spelling of a 64-byte seal: 86 base64url characters whose last 4 unused bits are zero. */
const ED25519_SEAL = /^ed25519:[A-Za-z0-9_-]{85}[AQgw]$/u;

/** Runtime-owned authority from a verified launch file or the private issuer channel. */
export interface VerifiedProductionHostBootProof {
  readonly kind: "verified-production-host-boot";
}

interface VerifiedBoot {
  readonly activationInput: ActivationInput;
  readonly activationDigest: `b3:${string}`;
  readonly artifactPins?: ArtifactPins;
  readonly launch: ProductionHostBootIdentityV1;
  readonly publication: Omit<ProductionHostBootPublicationV1, "artifactDigest"> & {
    readonly artifactDigest?: `b3:${string}`;
  };
}

/** Issuer data delivered on the existing host's private activation channel. */
export interface ProductionHostChannelSuccessorV1 {
  readonly activationInput: ActivationInput;
  readonly activationDigest: `b3:${string}`;
  readonly artifactPins: ArtifactPins | null;
  readonly launch: ProductionHostBootIdentityV1;
  readonly publication: Pick<
    ProductionHostBootPublicationV1,
    "publicationRef" | "publicationDigest" | "releaseImageId"
  >;
}

export type ProductionHostBootFaultReason =
  | "activation-envelope-authentication-failed"
  | "unowned-activation-proof"
  | "boot-record-missing"
  | "boot-record-unreadable"
  | "boot-record-malformed"
  | "release-image-mismatch"
  | "publication-identity-mismatch";

const verifiedBoots = new WeakMap<VerifiedProductionHostBootProof, VerifiedBoot>();

export function productionHostBootFault(
  reason: ProductionHostBootFaultReason,
  message: string,
  cause?: unknown,
): Error {
  return Object.assign(
    new Error(
      `KST_SERVER_ACTIVATION_HANDOFF_REFUSED: ${message}`,
      cause === undefined ? undefined : { cause },
    ),
    {
      name: "ShapePlanError",
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED" as const,
      candidateDisposition: "transient" as const,
      fault: "system" as const,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({ component: "project-host-activation-handoff" as const, reason }),
      }),
    },
  );
}

function canonical(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value !== "object" || value === undefined) {
    throw productionHostBootFault("boot-record-malformed", "boot envelope is not canonical JSON");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.some((key) => record[key] === undefined)) {
    throw productionHostBootFault("boot-record-malformed", "boot envelope is not canonical JSON");
  }
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function exactRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw productionHostBootFault("boot-record-malformed", "boot envelope has an invalid shape");
  }
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw productionHostBootFault("boot-record-malformed", "boot envelope has an invalid shape");
  }
  return record;
}

function ownActivationInput(value: unknown): ActivationInput {
  const hasPrior =
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.hasOwn(value, "expectedPriorActivation");
  const hasViewMode =
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.hasOwn(value, "viewMode");
  const hasRowRules =
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.hasOwn(value, "rowRules");
  const hasRenames =
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.hasOwn(value, "renames");
  const input = exactRecord(value, [
    "tenantId",
    "moduleId",
    "shapes",
    "acceptedSelector",
    ...(hasPrior ? ["expectedPriorActivation"] : []),
    ...(hasViewMode ? ["viewMode"] : []),
    ...(hasRowRules ? ["rowRules"] : []),
    ...(hasRenames ? ["renames"] : []),
  ]);
  let rowRules: ActivationInput["rowRules"];
  if (hasRowRules) {
    try {
      rowRules = ownShapeRowRules(input.rowRules);
    } catch (error) {
      throw productionHostBootFault(
        "boot-record-malformed",
        "boot envelope row rules are invalid",
        error,
      );
    }
  }
  let renames: ActivationInput["renames"];
  if (hasRenames) {
    try {
      renames = ownShapeRenames(input.renames);
    } catch (error) {
      throw productionHostBootFault(
        "boot-record-malformed",
        "boot envelope renames are invalid",
        error,
      );
    }
    // Renames name a transition from a predecessor.
    if (!hasPrior) {
      throw productionHostBootFault(
        "boot-record-malformed",
        "boot envelope renames have no prior activation",
      );
    }
  }
  if (hasViewMode && input.viewMode !== "historical") {
    throw productionHostBootFault("boot-record-malformed", "boot envelope viewing mode is invalid");
  }
  const selector = exactRecord(input.acceptedSelector, [
    "head",
    "acceptedRevisionId",
    "acceptedRecordId",
  ]);
  const head = exactRecord(selector.head, ["sessionId", "walEpoch", "seq", "projectId"]);
  if (
    typeof input.tenantId !== "string" ||
    input.tenantId.length === 0 ||
    typeof input.moduleId !== "string" ||
    input.moduleId.length === 0 ||
    !Array.isArray(input.shapes) ||
    !isCanonicalId("apr2_b3:", selector.acceptedRevisionId) ||
    !isCanonicalId("aprr3_b3:", selector.acceptedRecordId) ||
    typeof head.sessionId !== "string" ||
    head.sessionId.length === 0 ||
    typeof head.walEpoch !== "string" ||
    head.walEpoch.length === 0 ||
    !isCanonicalId("npr2_b3:", head.projectId) ||
    !Number.isSafeInteger(head.seq) ||
    (head.seq as number) < 0
  ) {
    throw productionHostBootFault(
      "boot-record-malformed",
      "boot envelope activation input is invalid",
    );
  }
  const shapes = input.shapes.map((value) => {
    const shape = exactRecord(value, ["entity", "ordinal", "contentId"]);
    if (
      typeof shape.entity !== "string" ||
      shape.entity.length === 0 ||
      !Number.isSafeInteger(shape.ordinal) ||
      (shape.ordinal as number) < 0 ||
      typeof shape.contentId !== "string" ||
      shape.contentId.length === 0
    ) {
      throw productionHostBootFault("boot-record-malformed", "boot envelope shape is invalid");
    }
    return Object.freeze({
      entity: shape.entity,
      ordinal: shape.ordinal as number,
      contentId: shape.contentId,
    });
  });
  const expectedPriorActivation = hasPrior
    ? (() => {
        const hasPriorShapes =
          input.expectedPriorActivation !== null &&
          typeof input.expectedPriorActivation === "object" &&
          !Array.isArray(input.expectedPriorActivation) &&
          Object.hasOwn(input.expectedPriorActivation, "shapes");
        const prior = exactRecord(input.expectedPriorActivation, [
          "moduleId",
          "acceptedSelector",
          ...(hasPriorShapes ? ["shapes"] : []),
        ]);
        const accepted = exactRecord(prior.acceptedSelector, [
          "head",
          "acceptedRevisionId",
          "acceptedRecordId",
        ]);
        const priorHead = exactRecord(accepted.head, ["sessionId", "walEpoch", "seq", "projectId"]);
        if (
          typeof prior.moduleId !== "string" ||
          prior.moduleId.length === 0 ||
          !isCanonicalId("apr2_b3:", accepted.acceptedRevisionId) ||
          !isCanonicalId("aprr3_b3:", accepted.acceptedRecordId) ||
          typeof priorHead.sessionId !== "string" ||
          priorHead.sessionId.length === 0 ||
          typeof priorHead.walEpoch !== "string" ||
          priorHead.walEpoch.length === 0 ||
          !isCanonicalId("npr2_b3:", priorHead.projectId) ||
          !Number.isSafeInteger(priorHead.seq) ||
          (priorHead.seq as number) < 0
        ) {
          throw productionHostBootFault(
            "boot-record-malformed",
            "boot envelope prior activation is invalid",
          );
        }
        const priorShapes = hasPriorShapes
          ? (() => {
              if (!Array.isArray(prior.shapes)) {
                throw productionHostBootFault(
                  "boot-record-malformed",
                  "boot envelope prior shapes are invalid",
                );
              }
              return Object.freeze(
                prior.shapes.map((value) => {
                  const shape = exactRecord(value, ["entity", "ordinal", "contentId"]);
                  if (
                    typeof shape.entity !== "string" ||
                    shape.entity.length === 0 ||
                    !Number.isSafeInteger(shape.ordinal) ||
                    (shape.ordinal as number) < 0 ||
                    typeof shape.contentId !== "string" ||
                    shape.contentId.length === 0
                  ) {
                    throw productionHostBootFault(
                      "boot-record-malformed",
                      "boot envelope prior shape is invalid",
                    );
                  }
                  return Object.freeze({
                    entity: shape.entity,
                    ordinal: shape.ordinal as number,
                    contentId: shape.contentId,
                  });
                }),
              );
            })()
          : undefined;
        return Object.freeze({
          moduleId: prior.moduleId,
          acceptedSelector: Object.freeze({
            head: Object.freeze({
              sessionId: priorHead.sessionId,
              walEpoch: priorHead.walEpoch,
              seq: priorHead.seq as number,
              projectId:
                priorHead.projectId as ActivationInput["acceptedSelector"]["head"]["projectId"],
            }),
            acceptedRevisionId: accepted.acceptedRevisionId as `apr2_b3:${string}`,
            acceptedRecordId: accepted.acceptedRecordId as `aprr3_b3:${string}`,
          }),
          ...(priorShapes === undefined ? {} : { shapes: priorShapes }),
        });
      })()
    : undefined;
  return Object.freeze({
    tenantId: input.tenantId,
    moduleId: input.moduleId,
    shapes: Object.freeze(shapes),
    acceptedSelector: Object.freeze({
      head: Object.freeze({
        sessionId: head.sessionId,
        walEpoch: head.walEpoch,
        seq: head.seq as number,
        projectId: head.projectId as ActivationInput["acceptedSelector"]["head"]["projectId"],
      }),
      acceptedRevisionId: selector.acceptedRevisionId as `apr2_b3:${string}`,
      acceptedRecordId: selector.acceptedRecordId as `aprr3_b3:${string}`,
    }),
    ...(expectedPriorActivation === undefined ? {} : { expectedPriorActivation }),
    ...(hasViewMode ? { viewMode: "historical" as const } : {}),
    ...(rowRules === undefined ? {} : { rowRules }),
    ...(renames === undefined ? {} : { renames }),
  });
}

function ownLaunch(value: unknown): ProductionHostBootIdentityV1 {
  const launch = exactRecord(value, ["token", "generation", "manifestDigest"]);
  if (
    typeof launch.token !== "string" ||
    !/^[0-9a-f]{32}$/u.test(launch.token) ||
    !Number.isSafeInteger(launch.generation) ||
    (launch.generation as number) < 1 ||
    typeof launch.manifestDigest !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(launch.manifestDigest)
  ) {
    throw productionHostBootFault(
      "boot-record-malformed",
      "boot envelope launch identity is invalid",
    );
  }
  return Object.freeze({
    token: launch.token,
    generation: launch.generation as number,
    manifestDigest: launch.manifestDigest,
  });
}

function ownArtifactPins(value: unknown): ArtifactPins | undefined {
  if (value === null) return undefined;
  const pins = exactRecord(value, ["programId", "activationId"]);
  if (
    typeof pins.programId !== "string" ||
    pins.programId.length === 0 ||
    typeof pins.activationId !== "string" ||
    pins.activationId.length === 0
  ) {
    throw productionHostBootFault(
      "boot-record-malformed",
      "boot envelope artifact pins are invalid",
    );
  }
  return Object.freeze({ programId: pins.programId, activationId: pins.activationId });
}

function ownPublication(value: unknown): ProductionHostBootPublicationV1 {
  const hasSuccessor =
    value !== null && typeof value === "object" && Object.hasOwn(value, "serverSuccessorDigest");
  const publication = exactRecord(value, [
    "publicationRef",
    "publicationDigest",
    "artifactDigest",
    "releaseImageId",
    ...(hasSuccessor ? ["serverSuccessorDigest"] : []),
  ]);
  if (
    typeof publication.publicationRef !== "string" ||
    !/^pp1_b3:[0-9a-f]+$/u.test(publication.publicationRef) ||
    typeof publication.publicationDigest !== "string" ||
    !/^b3:[0-9a-f]+$/u.test(publication.publicationDigest) ||
    !isCanonicalId("b3:", publication.artifactDigest) ||
    (hasSuccessor && !isCanonicalId("b3:", publication.serverSuccessorDigest)) ||
    !isReleaseImageId(publication.releaseImageId)
  ) {
    throw productionHostBootFault(
      "boot-record-malformed",
      "boot envelope publication identity is invalid",
    );
  }
  return Object.freeze({
    publicationRef: publication.publicationRef,
    publicationDigest: publication.publicationDigest,
    artifactDigest: publication.artifactDigest as `b3:${string}`,
    releaseImageId: publication.releaseImageId,
    ...(hasSuccessor
      ? { serverSuccessorDigest: publication.serverSuccessorDigest as `b3:${string}` }
      : {}),
  });
}

/**
 * Version-local file holding a staged image's complete server successor message (basis null), next
 * to `publication.json`; a production host reads it at boot.
 */
export const SERVER_SUCCESSOR_FILE = "server-successor.json";

/**
 * Bind delivered server successor bytes to the signed publication: the reading
 * process hashes them once. A publication without a digest admits no successor.
 */
export function verifyServerSuccessorDigest(
  publication: Pick<ProductionHostBootPublicationV1, "serverSuccessorDigest">,
  bytes: Uint8Array | undefined,
): void {
  if (
    (bytes === undefined) !== (publication.serverSuccessorDigest === undefined) ||
    (bytes !== undefined && hashCanonicalId("b3:", bytes) !== publication.serverSuccessorDigest)
  ) {
    throw productionHostBootFault(
      "publication-identity-mismatch",
      "server successor bytes differ from the authenticated activation",
    );
  }
}

export function ownProductionHostPublicationRecord(
  value: unknown,
): ProductionHostPublicationRecordV4 {
  const hasSuccessor =
    value !== null && typeof value === "object" && Object.hasOwn(value, "serverSuccessorDigest");
  const record = exactRecord(value, [
    "revision",
    "versionId",
    "publicationRef",
    "publicationDigest",
    "artifactDigest",
    "releaseImageId",
    ...(hasSuccessor ? ["serverSuccessorDigest"] : []),
  ]);
  const publication = ownPublication({
    publicationRef: record.publicationRef,
    publicationDigest: record.publicationDigest,
    artifactDigest: record.artifactDigest,
    releaseImageId: record.releaseImageId,
    ...(hasSuccessor ? { serverSuccessorDigest: record.serverSuccessorDigest } : {}),
  });
  if (
    record.revision !== 4 ||
    typeof record.versionId !== "string" ||
    record.versionId.length === 0
  ) {
    throw productionHostBootFault(
      "publication-identity-mismatch",
      "version-local publication identity is invalid",
    );
  }
  return Object.freeze({ revision: 4, versionId: record.versionId, ...publication });
}

/** Exact bytes signed by the publication owner and verified by server-host. */
export function productionHostBootPayloadBytes(payload: unknown): Uint8Array {
  return Buffer.from(canonical(payload), "utf8");
}

export function productionHostActivationDigest(input: ActivationInput): `b3:${string}` {
  return hashCanonicalId("b3:", utf8Bytes(canonical(input)));
}

/** The channel establishes issuer authority; keep decoded identity without signing or hashing it. */
export function acceptProductionHostChannelSuccessor(
  value: unknown,
): VerifiedProductionHostBootProof {
  const row = exactRecord(value, [
    "activationInput",
    "activationDigest",
    "artifactPins",
    "launch",
    "publication",
  ]);
  const activationInput = ownActivationInput(row.activationInput);
  const artifactPins = ownArtifactPins(row.artifactPins);
  const launch = ownLaunch(row.launch);
  const publication = exactRecord(row.publication, [
    "publicationRef",
    "publicationDigest",
    "releaseImageId",
  ]);
  if (
    !isCanonicalId("b3:", row.activationDigest) ||
    typeof publication.publicationRef !== "string" ||
    !/^pp1_b3:[0-9a-f]+$/u.test(publication.publicationRef) ||
    typeof publication.publicationDigest !== "string" ||
    !/^b3:[0-9a-f]+$/u.test(publication.publicationDigest) ||
    !isReleaseImageId(publication.releaseImageId)
  ) {
    throw productionHostBootFault("boot-record-malformed", "channel successor identity is invalid");
  }
  const proof = Object.freeze({ kind: "verified-production-host-boot" as const });
  verifiedBoots.set(
    proof,
    Object.freeze({
      activationInput,
      activationDigest: row.activationDigest as `b3:${string}`,
      ...(artifactPins === undefined ? {} : { artifactPins }),
      launch,
      publication: Object.freeze({
        publicationRef: publication.publicationRef,
        publicationDigest: publication.publicationDigest,
        releaseImageId: publication.releaseImageId,
      }),
    }),
  );
  return proof;
}

/** `verificationKey` is the publisher's raw public key, `ed25519:<base64url>`. */
export function verifyProductionHostBootEnvelope(
  value: unknown,
  verificationKey: string,
): VerifiedProductionHostBootProof {
  const envelope = exactRecord(value, ["revision", "payload", "seal"]);
  let publicKey: Uint8Array;
  try {
    publicKey = parseEd25519Key(verificationKey);
  } catch {
    throw productionHostBootFault(
      "activation-envelope-authentication-failed",
      "boot envelope signature is invalid",
    );
  }
  if (
    envelope.revision !== 4 ||
    typeof envelope.seal !== "string" ||
    !ED25519_SEAL.test(envelope.seal)
  ) {
    throw productionHostBootFault(
      "activation-envelope-authentication-failed",
      "boot envelope signature is invalid",
    );
  }
  let authenticated = false;
  try {
    authenticated = ed25519Verify(
      publicKey,
      productionHostBootPayloadBytes(envelope.payload),
      Buffer.from(envelope.seal.slice("ed25519:".length), "base64url"),
    );
  } catch {
    authenticated = false;
  }
  if (!authenticated) {
    throw productionHostBootFault(
      "activation-envelope-authentication-failed",
      "boot envelope authentication failed",
    );
  }
  const payload = exactRecord(envelope.payload, [
    "projectShapeActivationInput",
    "artifactPins",
    "launch",
    "publication",
  ]);
  const activationInput = ownActivationInput(payload.projectShapeActivationInput);
  const artifactPins = ownArtifactPins(payload.artifactPins);
  const launch = ownLaunch(payload.launch);
  const publication = ownPublication(payload.publication);
  const proof = Object.freeze({ kind: "verified-production-host-boot" as const });
  verifiedBoots.set(
    proof,
    Object.freeze({
      activationInput,
      activationDigest: productionHostActivationDigest(activationInput),
      ...(artifactPins === undefined ? {} : { artifactPins }),
      launch,
      publication,
    }),
  );
  return proof;
}

export function productionHostBootFromProof(proof: unknown): VerifiedBoot {
  if (proof === null || typeof proof !== "object") {
    throw productionHostBootFault(
      "unowned-activation-proof",
      "production host activation proof is absent",
    );
  }
  const verified = verifiedBoots.get(proof as VerifiedProductionHostBootProof);
  if (verified === undefined) {
    throw productionHostBootFault(
      "unowned-activation-proof",
      "production host activation proof is not verifier-owned",
    );
  }
  return verified;
}
