import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { clientModuleUrl } from "@karst/atlas";
import type { ProjectDeliveryIntentV4 } from "@karst/authoring/project-session";
import {
  ownProjectContentDigest,
  ownProjectPublicationRef,
  ownProjectVersionId,
  type ProjectContentDigest,
  type ProjectPublicationRef,
  type ProjectVersionId,
} from "./publication-identity.js";

export {
  ownProjectContentDigest,
  ownProjectPublicationRef,
  ownProjectVersionId,
  type ProjectContentDigest,
  type ProjectPublicationRef,
  type ProjectVersionId,
} from "./publication-identity.js";

export interface ProjectPublicationArtifactDigest {
  readonly storageKey: string;
  readonly digest: ProjectContentDigest;
}

interface ProjectPublicationCompilerInputs {
  readonly installedGraphIdentity: `b3:${string}`;
  readonly sortedRequestedSpecifiers: readonly string[];
  readonly baseClientLibraryHash: ProjectContentDigest;
  readonly ecosystemCandidateDigest: ProjectContentDigest | null;
  readonly ecosystemModuleHash: ProjectContentDigest | null;
  readonly ecosystemModuleUrl: string | null;
  readonly browserShellDigest: ProjectContentDigest;
}

export interface ProjectPublicationStylesheetGraph {
  readonly selectedEntries: readonly string[];
  readonly graphId: string;
  readonly compileInputId: `sci2_b3:${string}`;
  readonly artifactId: ProjectContentDigest;
  readonly cssDigest: ProjectContentDigest;
}

interface ProjectSourceOnlyAbsence {
  readonly server: false | true;
  readonly database: false;
  readonly schema: false | true;
  readonly zero: false;
  readonly docker: false;
}

interface ProjectPublicationCarrier {
  readonly path: string;
  readonly moduleId: string;
}

export interface ProjectPublicationClientModule {
  readonly url: string;
  readonly hash: ProjectContentDigest;
}

/**
 * Occurrence-bound immutable publication receipt prepared before the accepted
 * WAL row exists. This is not a serving activation; the post-WAL activation
 * row adds the exact acceptedRecordId selector.
 */
export interface ProjectPublicationReceipt {
  readonly publicationRef: ProjectPublicationRef;
  /** History selector carried beside the complete accepted HeadRef. */
  readonly acceptedRevisionId?: `apr2_b3:${string}`;
  readonly acceptedHead: ProjectDeliveryIntentV4["head"];
  readonly checkpointDigest: ProjectContentDigest;
  readonly projectId: string;
  readonly carrier: ProjectPublicationCarrier;
  readonly clientImageId: ProjectContentDigest;
  readonly coldModule: ProjectPublicationClientModule | null;
  readonly styleAuthorityDigest: ProjectContentDigest;
  readonly stylesheetGraph: ProjectPublicationStylesheetGraph;
  readonly compilerInputs: ProjectPublicationCompilerInputs;
  /** Release files; private checkpoint parts are committed by checkpointDigest instead. */
  readonly artifactDigests: readonly ProjectPublicationArtifactDigest[];
  readonly builderInputDigest: ProjectContentDigest;
  readonly versionId: ProjectVersionId;
  readonly sourceOnly: ProjectSourceOnlyAbsence;
}

/**
 * Whether an accepted image needs the project database: authored collections or server functions
 * (`[HUMAN]` 2026-10-09). Storage and program collection operations reach the database only
 * through these, so a client-only image without an existing database starts none.
 */
export function publicationNeedsProjectDatabase(receipt: ProjectPublicationReceipt): boolean {
  return receipt.sourceOnly.server || receipt.sourceOnly.schema;
}

const ENC = new TextEncoder();
const OWNED_PUBLICATION_RECEIPTS = new WeakSet<object>();
interface PublicationJsonSnapshot {
  readonly value: unknown;
  readonly json: string;
}
const PUBLICATION_JSON_SNAPSHOTS = new WeakMap<object, PublicationJsonSnapshot>();

/** Detach JSON data once and retain its canonical text with the deeply frozen snapshot. */
export function snapshotCanonicalPublicationJson(value: unknown): PublicationJsonSnapshot {
  if (value !== null && typeof value === "object") {
    const retained = PUBLICATION_JSON_SNAPSHOTS.get(value);
    if (retained !== undefined) return retained;
  }
  const json = canonicalPublicationJson(value);
  const parsed: unknown = JSON.parse(json);
  const freeze = (member: unknown): void => {
    if (member === null || typeof member !== "object") return;
    for (const child of Object.values(member)) freeze(child);
    Object.freeze(member);
  };
  freeze(parsed);
  const snapshot = Object.freeze({ value: parsed, json });
  if (parsed !== null && typeof parsed === "object") {
    PUBLICATION_JSON_SNAPSHOTS.set(parsed, snapshot);
  }
  return snapshot;
}

/** Snapshots of deeply frozen values, by the exact object: they cannot change after the check. */
const FROZEN_VALUE_SNAPSHOTS = new WeakMap<object, PublicationJsonSnapshot>();

function deeplyFrozen(value: unknown): boolean {
  if (value === null || typeof value !== "object") return true;
  return (
    Object.isFrozen(value) &&
    Object.values(Object.getOwnPropertyDescriptors(value)).every(
      (property) => "value" in property && deeplyFrozen(property.value),
    )
  );
}

/** {@link snapshotCanonicalPublicationJson}, detached once per deeply frozen value. */
export function frozenPublicationJsonSnapshot(value: unknown): PublicationJsonSnapshot {
  if (value === null || typeof value !== "object") return snapshotCanonicalPublicationJson(value);
  const known = FROZEN_VALUE_SNAPSHOTS.get(value);
  if (known !== undefined) return known;
  const snapshot = snapshotCanonicalPublicationJson(value);
  if (deeplyFrozen(value)) FROZEN_VALUE_SNAPSHOTS.set(value, snapshot);
  return snapshot;
}

/** Whether `value` is a detached snapshot (or retained record) whose canonical text is held. */
export function isRetainedPublicationJson(value: unknown): boolean {
  return value !== null && typeof value === "object" && PUBLICATION_JSON_SNAPSHOTS.has(value);
}

/**
 * Retain the canonical text of a frozen record of primitives this process built, so every later
 * canonical serialization of that object (publication digests) reuses it.
 */
export function retainOwnedPublicationJson<T extends object>(value: T): T {
  if (!PUBLICATION_JSON_SNAPSHOTS.has(value)) {
    if (
      !Object.isFrozen(value) ||
      Object.values(value).some((member) => member !== null && typeof member === "object")
    ) {
      throw new TypeError("retained publication JSON must be a frozen record of primitives");
    }
    PUBLICATION_JSON_SNAPSHOTS.set(
      value,
      Object.freeze({ value, json: canonicalPublicationJson(value) }),
    );
  }
  return value;
}

const OWNED_ARTIFACT_DIGESTS = new WeakSet<ProjectPublicationArtifactDigest>();

/** One validated `artifactDigests` row; receipt ownership keeps it, with its retained text. */
export function ownProjectPublicationArtifactDigest(
  storageKey: unknown,
  digest: unknown,
  at = "artifactDigest",
): ProjectPublicationArtifactDigest {
  const row = retainOwnedPublicationJson(
    Object.freeze({
      storageKey: ownString(storageKey, `${at}.storageKey`),
      digest: ownProjectContentDigest(digest, `${at}.digest`),
    }),
  );
  OWNED_ARTIFACT_DIGESTS.add(row);
  return row;
}

export function canonicalPublicationJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const retained = PUBLICATION_JSON_SNAPSHOTS.get(value);
  if (retained !== undefined) return retained.json;
  if (Array.isArray(value)) {
    // `join` writes an element whose text is `undefined` as nothing.
    let text = "[";
    for (let index = 0; index < value.length; index += 1)
      text += (index > 0 ? "," : "") + (canonicalPublicationJson(value[index]) ?? "");
    return `${text}]`;
  }
  const record = value as Record<string, unknown>;
  // The default sort orders strings by UTF-16 code unit, as `<` does.
  const keys = Object.keys(record).sort();
  let text = "{";
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index]!;
    text += `${index > 0 ? "," : ""}${JSON.stringify(key)}:${canonicalPublicationJson(record[key])}`;
  }
  return `${text}}`;
}

/**
 * `canonicalPublicationJson(left) === canonicalPublicationJson(right)` without building either
 * string: it stops at the first difference and compares byte arrays directly. It is stricter only
 * for `undefined` array elements, which the JSON join drops and publications never contain.
 */
export function sameCanonicalPublicationValue(left: unknown, right: unknown): boolean {
  // Source and base64 artifact strings can be large. JSON string encoding is
  // injective, so comparing strings directly preserves canonical equality.
  if (typeof left === "string" && typeof right === "string") return left === right;
  if (left === right && (left === null || typeof left === "object")) return true;
  if (left === null || typeof left !== "object" || right === null || typeof right !== "object") {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameCanonicalPublicationValue(left[index], right[index])) return false;
    }
    return true;
  }
  if (left instanceof Uint8Array && right instanceof Uint8Array) {
    if (left.byteLength !== right.byteLength) return false;
    for (let index = 0; index < left.byteLength; index += 1) {
      if (left[index] !== right[index]) return false;
    }
    return true;
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  // Equal cardinality plus own enumerable membership proves the key sets equal;
  // their order affects serialization, but not equality.
  for (const key of leftKeys) {
    if (!Object.prototype.propertyIsEnumerable.call(right, key)) return false;
    if (
      !sameCanonicalPublicationValue(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
      )
    )
      return false;
  }
  return true;
}

/** Digests of retained snapshots, whose canonical text is fixed. */
const SNAPSHOT_DIGESTS = new WeakMap<PublicationJsonSnapshot, ProjectContentDigest>();

export async function projectPublicationDigestOf(value: unknown): Promise<ProjectContentDigest> {
  return projectPublicationDigestNow(value);
}

/** {@link projectPublicationDigestOf} without the promise: hashing awaits nothing. */
export function projectPublicationDigestNow(value: unknown): ProjectContentDigest {
  const snapshot =
    value !== null && typeof value === "object" ? PUBLICATION_JSON_SNAPSHOTS.get(value) : undefined;
  const known = snapshot === undefined ? undefined : SNAPSHOT_DIGESTS.get(snapshot);
  if (known !== undefined) return known;
  const digest = ownProjectContentDigest(
    hashCanonicalId("b3:", ENC.encode(snapshot?.json ?? canonicalPublicationJson(value))),
    "publication digest",
  );
  if (snapshot !== undefined) SNAPSHOT_DIGESTS.set(snapshot, digest);
  return digest;
}

function exactRecord(
  value: unknown,
  required: readonly string[],
  at: string,
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) throw new TypeError(`${at}.${key} is an extra key`);
  }
  for (const key of required) {
    if (!Object.hasOwn(record, key)) throw new TypeError(`${at}.${key} is required`);
  }
  return record;
}

function ownString(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${at} must be a non-empty string`);
  return value;
}

function ownHead(value: unknown): ProjectDeliveryIntentV4["head"] {
  const record = exactRecord(value, ["sessionId", "walEpoch", "seq", "projectId"], "acceptedHead");
  const { sessionId, walEpoch, seq, projectId } = record;
  if (
    typeof sessionId !== "string" ||
    sessionId.length === 0 ||
    typeof walEpoch !== "string" ||
    walEpoch.length === 0 ||
    !Number.isSafeInteger(seq) ||
    (seq as number) < 0 ||
    !isCanonicalId("npr2_b3:", projectId)
  )
    throw new TypeError("acceptedHead is invalid");
  return Object.freeze({
    sessionId,
    walEpoch,
    seq: seq as number,
    projectId: projectId as ProjectDeliveryIntentV4["head"]["projectId"],
  });
}

const SOURCE_ONLY = Object.freeze({
  server: false,
  database: false,
  schema: false,
  zero: false,
  docker: false,
}) satisfies ProjectSourceOnlyAbsence;

export function ownProjectPublicationReceipt(value: unknown): ProjectPublicationReceipt {
  if (value !== null && typeof value === "object" && OWNED_PUBLICATION_RECEIPTS.has(value)) {
    return value as ProjectPublicationReceipt;
  }
  const record = exactRecord(
    value,
    [
      "publicationRef",
      "acceptedHead",
      "checkpointDigest",
      "projectId",
      "carrier",
      "clientImageId",
      "coldModule",
      "styleAuthorityDigest",
      "stylesheetGraph",
      "compilerInputs",
      "artifactDigests",
      "builderInputDigest",
      "versionId",
      "sourceOnly",
    ],
    "project publication receipt",
    ["acceptedRevisionId"],
  );
  const publicationRef = ownProjectPublicationRef(record.publicationRef);
  const rawAcceptedRevisionId = record.acceptedRevisionId;
  const acceptedRevisionId =
    rawAcceptedRevisionId === undefined
      ? undefined
      : (() => {
          if (!isCanonicalId("apr2_b3:", rawAcceptedRevisionId)) {
            throw new TypeError("acceptedRevisionId is invalid");
          }
          return rawAcceptedRevisionId as `apr2_b3:${string}`;
        })();
  const head = ownHead(record.acceptedHead);
  const projectId = record.projectId;
  if (!isCanonicalId("npr2_b3:", projectId)) {
    throw new TypeError("projectId is invalid");
  }
  if (head.projectId !== projectId)
    throw new TypeError("accepted head and normalized project identity differ");
  const carrier = exactRecord(record.carrier, ["path", "moduleId"], "carrier");
  const clientImageId = ownProjectContentDigest(record.clientImageId, "clientImageId");
  const coldModule =
    record.coldModule === null
      ? null
      : (() => {
          const cold = exactRecord(record.coldModule, ["url", "hash"], "coldModule");
          const hash = ownProjectContentDigest(cold.hash, "coldModule.hash");
          const url = ownString(cold.url, "coldModule.url");
          if (url !== clientModuleUrl(hash))
            throw new TypeError("coldModule.url does not match its content identity");
          return Object.freeze({ url, hash });
        })();
  const graph = exactRecord(
    record.stylesheetGraph,
    ["selectedEntries", "graphId", "compileInputId", "artifactId", "cssDigest"],
    "stylesheetGraph",
  );
  const selectedEntries = graph.selectedEntries;
  if (!Array.isArray(selectedEntries)) {
    throw new TypeError("stylesheetGraph.selectedEntries is invalid");
  }
  const entries = [...selectedEntries];
  if (entries.some((entry) => typeof entry !== "string")) {
    throw new TypeError("stylesheetGraph.selectedEntries is invalid");
  }
  if (entries.some((entry, index) => index > 0 && entries[index - 1]! >= entry)) {
    throw new TypeError("stylesheetGraph.selectedEntries must be unique and sorted");
  }
  const compiler = exactRecord(
    record.compilerInputs,
    [
      "installedGraphIdentity",
      "sortedRequestedSpecifiers",
      "baseClientLibraryHash",
      "ecosystemCandidateDigest",
      "ecosystemModuleHash",
      "ecosystemModuleUrl",
      "browserShellDigest",
    ],
    "compilerInputs",
  );
  const installedGraphIdentity = compiler.installedGraphIdentity;
  if (
    typeof installedGraphIdentity !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(installedGraphIdentity)
  ) {
    throw new TypeError("compilerInputs.installedGraphIdentity is invalid");
  }
  const rawRequestedSpecifiers = compiler.sortedRequestedSpecifiers;
  if (!Array.isArray(rawRequestedSpecifiers)) {
    throw new TypeError("compilerInputs.sortedRequestedSpecifiers is invalid");
  }
  const copiedRequestedSpecifiers = [...rawRequestedSpecifiers];
  if (copiedRequestedSpecifiers.some((specifier) => typeof specifier !== "string")) {
    throw new TypeError("compilerInputs.sortedRequestedSpecifiers is invalid");
  }
  const requestedSpecifiers = Object.freeze(copiedRequestedSpecifiers as string[]);
  if (
    requestedSpecifiers.some(
      (specifier, index) =>
        specifier.length === 0 || (index > 0 && requestedSpecifiers[index - 1]! >= specifier),
    )
  ) {
    throw new TypeError("compilerInputs.sortedRequestedSpecifiers must be unique and sorted");
  }
  const [ecosystemCandidateDigest, ecosystemModuleHash, ecosystemModuleUrl] = [
    compiler.ecosystemCandidateDigest,
    compiler.ecosystemModuleHash,
    compiler.ecosystemModuleUrl,
  ];
  const identity = [ecosystemCandidateDigest, ecosystemModuleHash, ecosystemModuleUrl];
  const absent = identity.every((value) => value === null);
  const complete = identity.every((value) => value !== null);
  if ((!absent && !complete) || (requestedSpecifiers.length > 0 && absent)) {
    throw new TypeError("compilerInputs ecosystem identity is incomplete for its exact roster");
  }
  // An empty authored roster may still select the partition's fixed eager runtime core.
  if (complete) {
    const candidateDigest = ownProjectContentDigest(
      ecosystemCandidateDigest,
      "compilerInputs.ecosystemCandidateDigest",
    );
    const moduleHash = ownProjectContentDigest(
      ecosystemModuleHash,
      "compilerInputs.ecosystemModuleHash",
    );
    if (
      typeof ecosystemModuleUrl !== "string" ||
      ecosystemModuleUrl !== clientModuleUrl(moduleHash) ||
      candidateDigest.length === 0
    ) {
      throw new TypeError("compilerInputs ecosystem module URL differs from its content identity");
    }
  }
  const rawArtifactDigests = record.artifactDigests;
  if (!Array.isArray(rawArtifactDigests)) throw new TypeError("artifactDigests is invalid");
  const artifactDigests = [...rawArtifactDigests].map((row, index) => {
    if (OWNED_ARTIFACT_DIGESTS.has(row)) return row as ProjectPublicationArtifactDigest;
    const digest = exactRecord(row, ["storageKey", "digest"], `artifactDigests[${index}]`);
    return ownProjectPublicationArtifactDigest(
      digest.storageKey,
      digest.digest,
      `artifactDigests[${index}]`,
    );
  });
  if (
    artifactDigests.some(
      (row, index) => index > 0 && artifactDigests[index - 1]!.storageKey >= row.storageKey,
    )
  ) {
    throw new TypeError("artifactDigests must be unique and sorted");
  }
  const sourceOnly = exactRecord(
    record.sourceOnly,
    ["server", "database", "schema", "zero", "docker"],
    "sourceOnly",
  );
  const { server, schema } = sourceOnly;
  if (
    (server !== false && server !== true) ||
    sourceOnly.database !== false ||
    sourceOnly.zero !== false ||
    sourceOnly.docker !== false
  ) {
    throw new TypeError("sourceOnly must prove typed absence");
  }
  if (schema !== false && schema !== true) {
    throw new TypeError("sourceOnly.schema is invalid");
  }
  const versionId = ownProjectVersionId(record.versionId);
  const compileInputId = graph.compileInputId;
  const receipt = Object.freeze({
    publicationRef,
    ...(acceptedRevisionId === undefined ? {} : { acceptedRevisionId }),
    acceptedHead: head,
    checkpointDigest: ownProjectContentDigest(record.checkpointDigest, "checkpointDigest"),
    projectId,
    carrier: Object.freeze({
      path: ownString(carrier.path, "carrier.path"),
      moduleId: ownString(carrier.moduleId, "carrier.moduleId"),
    }),
    clientImageId,
    coldModule,
    styleAuthorityDigest: ownProjectContentDigest(
      record.styleAuthorityDigest,
      "styleAuthorityDigest",
    ),
    stylesheetGraph: Object.freeze({
      selectedEntries: Object.freeze(entries),
      graphId: ownString(graph.graphId, "stylesheetGraph.graphId"),
      compileInputId: isCanonicalId("sci2_b3:", compileInputId)
        ? compileInputId
        : (() => {
            throw new TypeError("stylesheetGraph.compileInputId is invalid");
          })(),
      artifactId: ownProjectContentDigest(graph.artifactId, "stylesheetGraph.artifactId"),
      cssDigest: ownProjectContentDigest(graph.cssDigest, "stylesheetGraph.cssDigest"),
    }),
    compilerInputs: Object.freeze({
      installedGraphIdentity: installedGraphIdentity as `b3:${string}`,
      sortedRequestedSpecifiers: requestedSpecifiers,
      baseClientLibraryHash: ownProjectContentDigest(
        compiler.baseClientLibraryHash,
        "compilerInputs.baseClientLibraryHash",
      ),
      ecosystemCandidateDigest:
        ecosystemCandidateDigest === null
          ? null
          : ownProjectContentDigest(
              ecosystemCandidateDigest,
              "compilerInputs.ecosystemCandidateDigest",
            ),
      ecosystemModuleHash:
        ecosystemModuleHash === null
          ? null
          : ownProjectContentDigest(ecosystemModuleHash, "compilerInputs.ecosystemModuleHash"),
      ecosystemModuleUrl:
        ecosystemModuleUrl === null
          ? null
          : ownString(ecosystemModuleUrl, "compilerInputs.ecosystemModuleUrl"),
      browserShellDigest: ownProjectContentDigest(
        compiler.browserShellDigest,
        "compilerInputs.browserShellDigest",
      ),
    }),
    artifactDigests: Object.freeze(artifactDigests),
    builderInputDigest: ownProjectContentDigest(record.builderInputDigest, "builderInputDigest"),
    versionId,
    sourceOnly: Object.freeze({
      server: server as false | true,
      database: false as const,
      schema: schema as false | true,
      zero: false as const,
      docker: false as const,
    }),
  });
  OWNED_PUBLICATION_RECEIPTS.add(receipt);
  return receipt;
}

export async function projectVersionIdFor(
  receipt: Pick<ProjectPublicationReceipt, "projectId" | "carrier" | "styleAuthorityDigest">,
): Promise<ProjectVersionId> {
  return projectPublicationDigestOf({
    domain: "project-publication-version-v2",
    projectId: receipt.projectId,
    carrier: receipt.carrier,
    styleAuthorityDigest: receipt.styleAuthorityDigest,
  });
}

export async function projectBuilderInputDigestFor(
  receipt: Pick<
    ProjectPublicationReceipt,
    | "acceptedHead"
    | "checkpointDigest"
    | "projectId"
    | "carrier"
    | "clientImageId"
    | "coldModule"
    | "styleAuthorityDigest"
    | "stylesheetGraph"
    | "compilerInputs"
  > &
    Pick<ProjectPublicationReceipt, "acceptedRevisionId"> & {
      /** The material digest, which binds every file descriptor and so every artifact digest. */
      readonly publicationDigest: ProjectContentDigest;
    },
): Promise<ProjectContentDigest> {
  return projectPublicationDigestOf({
    domain: "project-publication-builder-input-v3",
    ...(receipt.acceptedRevisionId === undefined
      ? {}
      : { acceptedRevisionId: receipt.acceptedRevisionId }),
    acceptedHead: receipt.acceptedHead,
    checkpointDigest: receipt.checkpointDigest,
    projectId: receipt.projectId,
    carrier: receipt.carrier,
    clientImageId: receipt.clientImageId,
    coldModule: receipt.coldModule,
    styleAuthorityDigest: receipt.styleAuthorityDigest,
    stylesheetGraph: receipt.stylesheetGraph,
    compilerInputs: receipt.compilerInputs,
    publicationDigest: receipt.publicationDigest,
  });
}

export async function projectPublicationRefFor(
  receipt: Pick<
    ProjectPublicationReceipt,
    "acceptedHead" | "checkpointDigest" | "builderInputDigest" | "versionId"
  > &
    Pick<ProjectPublicationReceipt, "acceptedRevisionId">,
): Promise<ProjectPublicationRef> {
  return `pp1_${await projectPublicationDigestOf({
    domain: "project-publication-ref-v1",
    ...(receipt.acceptedRevisionId === undefined
      ? {}
      : { acceptedRevisionId: receipt.acceptedRevisionId }),
    acceptedHead: receipt.acceptedHead,
    checkpointDigest: receipt.checkpointDigest,
    builderInputDigest: receipt.builderInputDigest,
    versionId: receipt.versionId,
  })}`;
}

/**
 * Derive a receipt's builder input digest and publication reference from its other fields and own
 * the result.
 */
export async function deriveProjectPublicationReceipt({
  publicationDigest,
  ...fields
}: Omit<ProjectPublicationReceipt, "builderInputDigest" | "publicationRef"> & {
  readonly publicationDigest: ProjectContentDigest;
}): Promise<ProjectPublicationReceipt> {
  const builderInputDigest = await projectBuilderInputDigestFor({ ...fields, publicationDigest });
  const publicationRef = await projectPublicationRefFor({ ...fields, builderInputDigest });
  return ownProjectPublicationReceipt({ ...fields, builderInputDigest, publicationRef });
}

export const PROJECT_SOURCE_ONLY_ABSENCE = SOURCE_ONLY;

/** Durable published entity roster for schema-bearing local PGlite activation. */
export const PROJECT_SCHEMA_ENTITIES_STORAGE_KEY = "schema/entities.json";
