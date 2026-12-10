import { hashCanonicalId } from "@karst/crypto";

import { isReleaseImageId, type ReleaseImageId } from "./release-image";
import type { ReloadLineage, ReloadStateCapsule } from "./reload-state-port";

export type ReloadScopeId = string & {
  readonly __reloadScopeId: unique symbol;
};

export type ExactReloadPreparationId = string & {
  readonly __exactReloadPreparationId: unique symbol;
};

export type ExactReloadRecordDigest = string & {
  readonly __exactReloadRecordDigest: unique symbol;
};

export type EncodedExactReloadRecord = string & {
  readonly __encodedExactReloadRecord: unique symbol;
};

export type ExactReloadIntent = Readonly<{
  reloadScopeId: ReloadScopeId;
  predecessorImageId: ReleaseImageId;
  successorImageId: ReleaseImageId;
}>;

export type ExactReloadRecordV1 = Readonly<{
  version: 1;
  preparationId: ExactReloadPreparationId;
  intent: ExactReloadIntent;
  capsule: ReloadStateCapsule;
}>;

export type ExactReloadRecordDecode =
  | Readonly<{ ok: true; record: ExactReloadRecordV1 }>
  | Readonly<{
      ok: false;
      defect: Readonly<{
        reason: "malformed" | "unsupported-version" | "non-canonical";
        path: string;
      }>;
    }>;

const DIGEST_DOMAIN = "exact-reload-record:v1\0";
const ENCODER = new TextEncoder();
/** Identity/key bound in UTF-16 code units; same as browser-shell `RELOAD_STATE_MAX_ID_CHARS`. */
const MAX_ID_CHARS = 512;

const RECORD_KEYS = ["capsule", "intent", "preparationId", "version"] as const;
const INTENT_KEYS = ["predecessorImageId", "reloadScopeId", "successorImageId"] as const;
const CAPSULE_KEYS = ["continuityPolicyId", "lineage", "predecessorImageId", "projectId"] as const;
const LINEAGE_KEYS = [
  "failedSlots",
  "failedSuccessorId",
  "installedImageId",
  "lastObservedImageId",
] as const;

const ADMISSION_ERRORS = new WeakSet<object>();

class AdmissionError extends Error {
  constructor(
    readonly path: string,
    readonly kind: "malformed" | "unsupported-version" = "malformed",
    detail = "invalid value",
  ) {
    super(`${path}: ${detail}`);
    ADMISSION_ERRORS.add(this);
  }
}

function isAdmissionError(error: unknown): error is AdmissionError {
  return typeof error === "object" && error !== null && ADMISSION_ERRORS.has(error);
}

function malformed(path: string, detail: string): never {
  throw new AdmissionError(path, "malformed", detail);
}

function stringAt(value: unknown, path: string): string {
  if (typeof value !== "string") malformed(path, "must be a string");
  return value;
}

function identityAt(value: unknown, path: string): string {
  const text = stringAt(value, path);
  if (text.length === 0) malformed(path, "must be a nonempty string");
  if (text.length > MAX_ID_CHARS) malformed(path, "must be at most 512 characters");
  return text;
}

function imageIdAt(value: unknown, path: string): ReleaseImageId {
  if (!isReleaseImageId(value)) malformed(path, "must be a ReleaseImageId");
  return value;
}

function exactRecord(
  value: unknown,
  path: string,
  keys: readonly string[],
): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    malformed(path, "must be a record");
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    malformed(path, "must be a plain record");
  }

  const descriptors = Object.getOwnPropertyDescriptors(value);
  const expected = new Set(keys);
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key === "symbol") malformed(path, "must not contain symbol keys");
    if (!expected.has(key)) malformed(`${path}.${key}`, "is an extra field");
    const descriptor = descriptors[key]!;
    if (!("value" in descriptor) || !descriptor.enumerable) {
      malformed(`${path}.${key}`, "must be an enumerable data field");
    }
  }
  for (const key of keys) {
    if (!Object.hasOwn(descriptors, key)) malformed(`${path}.${key}`, "is required");
  }

  const snapshot: Record<string, unknown> = {};
  for (const key of keys) snapshot[key] = descriptors[key]!.value;
  return snapshot;
}

function plainArray(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    malformed(path, "must be an array");
  }

  const descriptors = Object.getOwnPropertyDescriptors(value);
  const lengthDescriptor = (descriptors as Readonly<Record<string, PropertyDescriptor>>)["length"];
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    lengthDescriptor.enumerable ||
    typeof lengthDescriptor.value !== "number" ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0
  ) {
    malformed(`${path}.length`, "must be an own non-enumerable data field");
  }
  const length = lengthDescriptor.value as number;
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key === "symbol") malformed(path, "must not contain symbol keys");
    if (key === "length") continue;
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0 || index >= length || String(index) !== key) {
      malformed(`${path}.${key}`, "is an extra array field");
    }
  }

  const snapshot: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = descriptors[String(index)];
    if (descriptor === undefined) malformed(`${path}[${index}]`, "must not be an array hole");
    if (!("value" in descriptor) || !descriptor.enumerable) {
      malformed(`${path}[${index}]`, "must be an enumerable data element");
    }
    snapshot.push(descriptor.value);
  }
  return snapshot;
}

function sortedStringSet(value: unknown, path: string): readonly string[] {
  const items = plainArray(value, path).map((item, index) => identityAt(item, `${path}[${index}]`));
  const seen = new Set<string>();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    if (seen.has(item)) malformed(`${path}[${index}]`, "must not be duplicated");
    seen.add(item);
  }
  return Object.freeze([...items].sort());
}

function lineageAt(
  value: unknown,
  path: string,
  predecessorImageId: string,
  predecessorPath: string,
): ReloadLineage {
  const input = exactRecord(value, path, LINEAGE_KEYS);
  const installedImageId = identityAt(input.installedImageId, `${path}.installedImageId`);
  const lastObservedImageId = identityAt(input.lastObservedImageId, `${path}.lastObservedImageId`);
  const failedSuccessorId = input.failedSuccessorId;
  if (failedSuccessorId !== null && typeof failedSuccessorId !== "string") {
    malformed(`${path}.failedSuccessorId`, "must be a string or null");
  }
  if (typeof failedSuccessorId === "string") {
    identityAt(failedSuccessorId, `${path}.failedSuccessorId`);
  }
  const failedSlots = sortedStringSet(input.failedSlots, `${path}.failedSlots`);
  const hasFailedId = failedSuccessorId !== null;
  const hasFailedSlots = failedSlots.length > 0;
  if (hasFailedId !== hasFailedSlots) {
    malformed(
      hasFailedId ? `${path}.failedSlots` : `${path}.failedSuccessorId`,
      hasFailedId
        ? "must be nonempty when failedSuccessorId is set"
        : "must be a string when failedSlots is nonempty",
    );
  }
  const base = typeof failedSuccessorId === "string" ? failedSuccessorId : installedImageId;
  if (predecessorImageId !== base) {
    malformed(
      predecessorPath,
      typeof failedSuccessorId === "string"
        ? "must equal failedSuccessorId"
        : "must equal installedImageId",
    );
  }
  return Object.freeze({
    failedSlots,
    failedSuccessorId,
    installedImageId,
    lastObservedImageId,
  });
}

function capsuleAt(value: unknown, path: string): ReloadStateCapsule {
  const input = exactRecord(value, path, CAPSULE_KEYS);
  const predecessorImageId = identityAt(input.predecessorImageId, `${path}.predecessorImageId`);
  return Object.freeze({
    continuityPolicyId: identityAt(input.continuityPolicyId, `${path}.continuityPolicyId`),
    lineage: lineageAt(
      input.lineage,
      `${path}.lineage`,
      predecessorImageId,
      `${path}.predecessorImageId`,
    ),
    predecessorImageId,
    projectId: identityAt(input.projectId, `${path}.projectId`),
  });
}

function admitExactReloadRecord(value: unknown): ExactReloadRecordV1 {
  const input = exactRecord(value, "$", RECORD_KEYS);
  if (typeof input.version !== "number" || !Number.isSafeInteger(input.version)) {
    malformed("$.version", "must be an integer");
  }
  if (input.version !== 1) {
    throw new AdmissionError("$.version", "unsupported-version", "is unsupported");
  }

  const intentInput = exactRecord(input.intent, "$.intent", INTENT_KEYS);
  const intent = Object.freeze({
    predecessorImageId: imageIdAt(intentInput.predecessorImageId, "$.intent.predecessorImageId"),
    reloadScopeId: identityAt(intentInput.reloadScopeId, "$.intent.reloadScopeId") as ReloadScopeId,
    successorImageId: imageIdAt(intentInput.successorImageId, "$.intent.successorImageId"),
  });
  const capsule = capsuleAt(input.capsule, "$.capsule");
  if (capsule.projectId !== intent.reloadScopeId) {
    malformed("$.capsule.projectId", "must equal intent.reloadScopeId");
  }
  if (capsule.predecessorImageId !== intent.predecessorImageId) {
    malformed("$.capsule.predecessorImageId", "must equal intent.predecessorImageId");
  }
  return Object.freeze({
    capsule,
    intent,
    preparationId: identityAt(input.preparationId, "$.preparationId") as ExactReloadPreparationId,
    version: 1,
  });
}

type CanonicalJson =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalJson[]
  | { readonly [key: string]: CanonicalJson };

function canonicalJson(value: CanonicalJson): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Object.is(value, -0) ? "-0" : JSON.stringify(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Readonly<Record<string, CanonicalJson>>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key]!)}`)
    .join(",")}}`;
}

function encodeAdmittedRecord(record: ExactReloadRecordV1): EncodedExactReloadRecord {
  return canonicalJson(record as unknown as CanonicalJson) as EncodedExactReloadRecord;
}

export function encodeExactReloadRecord(record: ExactReloadRecordV1): EncodedExactReloadRecord {
  try {
    return encodeAdmittedRecord(admitExactReloadRecord(record));
  } catch (error) {
    if (isAdmissionError(error)) throw new TypeError(error.message);
    throw new TypeError("$: exact reload record inspection failed");
  }
}

export function decodeExactReloadRecord(encoded: string): ExactReloadRecordDecode {
  if (typeof encoded !== "string") {
    return Object.freeze({
      ok: false,
      defect: Object.freeze({ reason: "malformed", path: "$" }),
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(encoded);
  } catch {
    return Object.freeze({
      ok: false,
      defect: Object.freeze({ reason: "malformed", path: "$" }),
    });
  }

  try {
    const record = admitExactReloadRecord(parsed);
    if (encodeAdmittedRecord(record) !== encoded) {
      return Object.freeze({
        ok: false,
        defect: Object.freeze({ reason: "non-canonical", path: "$" }),
      });
    }
    return Object.freeze({ ok: true, record });
  } catch (error) {
    if (isAdmissionError(error)) {
      return Object.freeze({
        ok: false,
        defect: Object.freeze({ reason: error.kind, path: error.path }),
      });
    }
    return Object.freeze({
      ok: false,
      defect: Object.freeze({ reason: "malformed", path: "$" }),
    });
  }
}

export function digestExactReloadRecord(
  encoded: EncodedExactReloadRecord,
): ExactReloadRecordDigest {
  if (typeof encoded !== "string") {
    throw new TypeError("encoded exact reload record must be a string");
  }
  return hashCanonicalId(
    "b3:",
    ENCODER.encode(DIGEST_DOMAIN + encoded),
  ) as unknown as ExactReloadRecordDigest;
}
