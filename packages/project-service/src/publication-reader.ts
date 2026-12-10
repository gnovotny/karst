/**
 * The serving reader of bound publications: posted publications and their files, file bytes and
 * text, and the ownership and receipt checks. The `worker` mode main thread loads it, so it imports
 * no compile-stack module; building, retention and history restore stay in `publication-store.ts`.
 */
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import {
  clientDataUrl,
  decodeUiPlanPartsV1,
  nfRecordIdOf,
  nfUnitIdOf,
  type UiPlanV1,
  bindContentIdToBytes,
} from "@karst/atlas";
import {
  decodeAcceptedServerArtifact,
  type AcceptedServerArtifactPieceSource,
  type VersionArtifact,
} from "@karst/app-host/publication";
import {
  canonicalPublicationJson,
  ownProjectPublicationArtifactDigest,
  ownProjectPublicationReceipt,
  projectPublicationDigestNow,
  retainOwnedPublicationJson,
  type ProjectContentDigest,
  type ProjectPublicationArtifactDigest,
} from "./publication-receipt.js";
import type {
  BoundProjectPublication,
  ProjectPublishedFile,
  ProjectPublicationMaterial,
  ProjectPublishedFileDescriptor,
  PublicationUiHandoffV1,
  FinalProjectPublicationCheckpointV6,
  NfDataBinding,
  ProjectPublishedFileRole,
  ProjectPublishedHttpEntriesV1,
} from "./publication-store.js";

const revisionDataFiles = new WeakMap<
  ProjectPublicationMaterial,
  ReadonlyMap<string, ProjectPublishedFile | null>
>();

/** Resolve a revision's data reference inside its already admitted immutable publication. */
export function projectRevisionDataFile(
  publication: Pick<BoundProjectPublication, "material">,
  digest: unknown,
): ProjectPublishedFile {
  if (typeof digest !== "string" || !isCanonicalId("b3:", digest)) {
    throw new TypeError("client revision data reference is not a canonical digest");
  }
  let index = revisionDataFiles.get(publication.material);
  if (index === undefined) {
    const files = new Map<string, ProjectPublishedFile | null>();
    for (const file of publication.material.files) {
      if (file.role !== "browser-asset" || file.encoding !== "utf8") continue;
      const path = clientDataUrl(file.digest);
      if (file.servedPath !== path || file.storageKey !== path.slice(1)) continue;
      // Duplicate qualifying files remain a refusal, even if they share the same object.
      files.set(file.digest, files.has(file.digest) ? null : file);
    }
    index = files;
    revisionDataFiles.set(publication.material, index);
  }
  const file = index.get(digest);
  if (file == null)
    throw new TypeError("client revision data is missing or differs from its content identity");
  return file;
}

export const revisionUiPlans = new WeakMap<
  ProjectPublicationMaterial,
  Readonly<{ digest: string; plan: UiPlanV1 }>
>();
/** Read the same checked plan parts as the browser from an immutable admitted publication. */
export function projectRevisionUiPlan(
  publication: Pick<BoundProjectPublication, "material">,
  digest: unknown,
): UiPlanV1 {
  const index = projectRevisionDataFile(publication, digest);
  const retained = revisionUiPlans.get(publication.material);
  if (retained?.digest === index.digest) return retained.plan;
  const plan = decodeUiPlanPartsV1(
    { id: index.digest, bytes: projectPublishedFileBytes(index) },
    (id) => {
      const file = projectRevisionDataFile(publication, id);
      return { id, bytes: projectPublishedFileBytes(file) };
    },
  );
  revisionUiPlans.set(publication.material, Object.freeze({ digest: index.digest, plan }));
  return plan;
}

export function exactFile(
  publication: BoundProjectPublication,
  predicate: (file: ProjectPublishedFile) => boolean,
  label: string,
): ProjectPublishedFile {
  const matches = publication.material.files.filter(predicate);
  if (matches.length !== 1) throw new TypeError(`${label} is not unique in the exact publication`);
  return matches[0]!;
}

/** The UI plan a revision-6 client manifest names, or null for an earlier manifest. */
export function publicationUiPlan(publication: BoundProjectPublication): UiPlanV1 | null {
  const revision = exactFile(
    publication,
    (file) => file.storageKey === "assets/client-revision.json" && file.role === "client-manifest",
    "project client revision",
  );
  const manifest = JSON.parse(projectPublishedFileText(revision)) as {
    readonly revision?: unknown;
    readonly uiPlanDataDigest?: unknown;
  };
  if (manifest === null || typeof manifest !== "object" || manifest.revision !== 6) return null;
  return projectRevisionUiPlan(publication, manifest.uiPlanDataDigest);
}

export function serverOwnedUiPlan(publication: BoundProjectPublication): UiPlanV1 | null {
  const plan = publicationUiPlan(publication);
  if (plan !== null && plan.entry.client !== null)
    throw new TypeError("projected UI publication has a client root");
  return plan;
}

/** An owned publication's UI handoff, or undefined when it has none. */
export function projectPublicationUiHandoff(
  publication: BoundProjectPublication,
): PublicationUiHandoffV1 | undefined {
  const owned = ownedPublications.get(publication);
  if (owned === undefined)
    throw new TypeError("publication UI handoff requires an owned publication");
  return owned.uiHandoff;
}

/** Storage key prefix of interpreted server data files; never served to a browser. */
export const SERVER_DATA_STORAGE_PREFIX = "server/interpreted/";

export function serverDataStorageKey(id: string): string {
  return `${SERVER_DATA_STORAGE_PREFIX}${id.replace(":", "-")}.json`;
}

export const HTTP_ENTRIES_STORAGE_KEY = "server/http-entries.json";
export const HTTP_ENTRIES_SERVED_PATH = "/__karst/internal/server/http-entries.json";

const PUBLISHED_HTTP_ENTRIES = new WeakMap<ProjectPublishedFile, ProjectPublishedHttpEntriesV1>();

/**
 * The HTTP method table a publication carries, or undefined for a project without a route
 * directory. The file is exact: publication verification re-derives it from the accepted server
 * artifact.
 */
export function projectPublicationHttpEntries(
  publication: BoundProjectPublication,
): Readonly<{ file: ProjectPublishedFile; table: ProjectPublishedHttpEntriesV1 }> | undefined {
  const files = publication.material.files.filter((file) => file.role === "http-entries");
  if (files.length === 0) return undefined;
  const file = files[0]!;
  if (
    files.length !== 1 ||
    file.storageKey !== HTTP_ENTRIES_STORAGE_KEY ||
    file.servedPath !== HTTP_ENTRIES_SERVED_PATH ||
    file.encoding !== "utf8"
  ) {
    throw new TypeError("publication HTTP method table is not canonical");
  }
  let table = PUBLISHED_HTTP_ENTRIES.get(file);
  if (table === undefined) {
    const record = canonicalJsonRecord(
      file,
      ["revision", "structureVersion", "entries"],
      "HTTP method table",
    );
    if (
      record.revision !== 1 ||
      typeof record.structureVersion !== "string" ||
      !Array.isArray(record.entries)
    ) {
      throw new TypeError("publication HTTP method table is invalid");
    }
    table = Object.freeze({
      revision: 1 as const,
      structureVersion: record.structureVersion,
      entries: Object.freeze(
        record.entries.map((entry, index) => {
          const row = exactRecord(entry, ["method", "path"], `HTTP method table entries[${index}]`);
          if (
            typeof row.method !== "string" ||
            typeof row.path !== "string" ||
            !row.path.startsWith("/")
          ) {
            throw new TypeError(`HTTP method table entries[${index}] is invalid`);
          }
          return Object.freeze({ method: row.method, path: row.path });
        }),
      ),
    });
    PUBLISHED_HTTP_ENTRIES.set(file, table);
  }
  return Object.freeze({ file, table });
}

/**
 * The piece bytes each server-piece file this process built carries: the array encoded or verified
 * under the file's digest, so its readers decode it without hashing it again.
 */
export const SERVER_PIECE_FILE_BYTES = new WeakMap<ProjectPublishedFile, Uint8Array>();

/** The bytes of a server-piece file: the array it was built from, else its decoded content. */
export function projectServerPieceBytes(file: ProjectPublishedFile): Uint8Array {
  return SERVER_PIECE_FILE_BYTES.get(file) ?? projectPublishedFileBytes(file);
}

const serverPieceSources = new WeakMap<
  readonly ProjectPublishedFile[],
  AcceptedServerArtifactPieceSource
>();

/**
 * The accepted server artifact pieces a publication's files carry, by piece id. Each file's bytes
 * are produced once per source, so pieces read from storage are verified once.
 */
export function projectServerPieceSource(
  files: readonly ProjectPublishedFile[],
): AcceptedServerArtifactPieceSource {
  let source = serverPieceSources.get(files);
  if (source === undefined) {
    const byId = new Map(
      files.filter((file) => file.role === "server-piece").map((file) => [file.digest, file]),
    );
    const bytes = new Map<string, Uint8Array>();
    source = (id) => {
      let piece = bytes.get(id);
      if (piece === undefined) {
        const file = byId.get(id as ProjectContentDigest);
        if (file === undefined) return undefined;
        piece = projectServerPieceBytes(file);
        bytes.set(id, piece);
      }
      return piece;
    };
    serverPieceSources.set(files, source);
  }
  return source;
}

/**
 * The delivery artifact id a published file is carried under in accepted history: the unit or
 * record id named by an interpreted data file's path (its plain `digest` is not that id), else
 * its digest.
 */
export function carriedArtifactIdOf(file: {
  readonly role?: unknown;
  readonly storageKey?: unknown;
  readonly digest?: unknown;
}): string {
  if (
    (file.role === "client-data" || file.role === "server-data") &&
    typeof file.storageKey === "string"
  ) {
    // A frozen file's id is read once: every serving contract looks up each of its files.
    const known = CARRIED_DATA_IDS.get(file);
    if (known !== undefined) return known;
    const name = file.storageKey.slice(file.storageKey.lastIndexOf("/") + 1);
    if (name.startsWith("b3-") && name.endsWith(".json")) {
      const id = `b3:${name.slice(3, -5)}`;
      if (Object.isFrozen(file)) CARRIED_DATA_IDS.set(file, id);
      return id;
    }
  }
  return file.digest as string;
}
const CARRIED_DATA_IDS = new WeakMap<object, string>();

/**
 * What serving reads of an owned publication beside its files, as plain data: its environment
 * names and its UI handoff. The authoring side's entry also holds the expanded checkpoint, which
 * never crosses to serving. A publication is owned exactly when it has an entry.
 */
export const ownedPublications = new WeakMap<
  BoundProjectPublication,
  Readonly<{
    environmentNames: readonly string[];
    uiHandoff?: PublicationUiHandoffV1;
    checkpoint?: FinalProjectPublicationCheckpointV6;
  }>
>();

/** What serving reads of an owned publication, as the authoring side posts it. */
export function projectPublicationServingV1(publication: BoundProjectPublication): Readonly<{
  environmentNames: readonly string[];
  uiHandoff?: PublicationUiHandoffV1;
}> {
  const owned = ownedPublications.get(publication);
  if (owned === undefined)
    throw new TypeError("publication serving data requires an owned publication");
  return owned.uiHandoff === undefined
    ? { environmentNames: owned.environmentNames }
    : { environmentNames: owned.environmentNames, uiHandoff: owned.uiHandoff };
}

/**
 * Own a publication the serving side merged from a posted delta (`publication-crossing.ts`): its
 * files are owned rows, its list passed the merge check, and its receipt gains the
 * `artifactDigests` its files derive.
 */
export function ownPostedPublicationV1(input: {
  readonly receipt: Readonly<Record<string, unknown>>;
  readonly checkpoint: Readonly<Record<string, unknown>>;
  readonly material: ProjectPublicationMaterial;
  readonly environmentNames: readonly string[];
  readonly uiHandoff?: PublicationUiHandoffV1;
}): BoundProjectPublication {
  const receipt = ownProjectPublicationReceipt({
    ...input.receipt,
    artifactDigests: publicationArtifactDigests(input.material.files),
  });
  const publication: BoundProjectPublication = Object.freeze({
    receipt,
    checkpoint: input.checkpoint,
    material: input.material,
  });
  ownedPublications.set(
    publication,
    Object.freeze({
      environmentNames: Object.freeze([...input.environmentNames]),
      ...(input.uiHandoff === undefined ? {} : { uiHandoff: input.uiHandoff }),
    }),
  );
  return publication;
}

/** One posted file row, owned by shape: the authoring side built it with its digest. */
export function ownPostedPublishedFileV1(value: unknown, index: number): ProjectPublishedFile {
  return ownFile(value, index);
}

// Per immutable file: its receipt row and descriptor, each with retained canonical text, so a
// publication digest serializes only the files an edit changed.
const publishedFileArtifactDigests = new WeakMap<object, ProjectPublicationArtifactDigest>();
const publishedFileDescriptors = new WeakMap<
  ProjectPublishedFile,
  ProjectPublishedFileDescriptor
>();

/** Private checkpoint parts belong to checkpointDigest, not the browser release asset grant. */
export function publicationArtifactDigests(
  files: readonly Pick<ProjectPublishedFileDescriptor, "storageKey" | "digest" | "role">[],
) {
  return Object.freeze(
    files
      .filter((file) => file.role !== "checkpoint-part")
      .map((file) => {
        let row = publishedFileArtifactDigests.get(file);
        if (row === undefined) {
          row = ownProjectPublicationArtifactDigest(file.storageKey, file.digest);
          if (Object.isFrozen(file)) publishedFileArtifactDigests.set(file, row);
        }
        return row;
      }),
  );
}

function retainedPublishedFileDescriptor(
  file: ProjectPublishedFile,
): ProjectPublishedFileDescriptor {
  let descriptor = publishedFileDescriptors.get(file);
  if (descriptor === undefined) {
    descriptor = retainOwnedPublicationJson(Object.freeze(projectPublishedFileDescriptor(file)));
    if (Object.isFrozen(file)) publishedFileDescriptors.set(file, descriptor);
  }
  return descriptor;
}

/**
 * File rows `inlinePublication` built from accepted history sidecars, with the sidecar array a
 * row's content was read from (undefined for a row whose content its descriptor block holds).
 * History hashed every sidecar against its id when it loaded it, so owning such a row checks its
 * shape but does not hash its content again.
 */
export const historyCarriedFileRows = new WeakMap<object, Uint8Array | undefined>();
/**
 * What a history-carried interpreted data row is under the id it was read by: history paired its
 * sidecar under that id with the scheme the delivery intent names (record or unit).
 */
export const historyCarriedNfKinds = new WeakMap<object, NfDataBinding["kind"]>();
/**
 * The decoded descriptor-block row a history-carried file was read under: the descriptor its
 * owned file has, so the next edit's unchanged blocks match the carried ones by identity.
 */
export const historyCarriedDescriptors = new WeakMap<object, ProjectPublishedFileDescriptor>();

export const ownedPublishedFiles = new WeakSet<ProjectPublishedFile>();
/**
 * Interpreted data files (client or server) whose NF id binding is known: built here from
 * bytes bound to their id (`requireNfId`), a file read from accepted history sidecars that
 * history hashed under that id, or a stored record or unit verified once when read.
 * Files are frozen and their content is a string, so the binding cannot drift.
 */
export const nfDataFiles = new WeakMap<ProjectPublishedFile, NfDataBinding>();

/** The id `bytes` have as `kind`. */
export function nfDataIdOf(kind: NfDataBinding["kind"], bytes: Uint8Array): string {
  return kind === "record"
    ? nfRecordIdOf(bytes)
    : kind === "unit"
      ? nfUnitIdOf(bytes)
      : hashCanonicalId("b3:", bytes);
}

export const ownedPublishedJson = new WeakMap<ProjectPublishedFile, unknown>();

export const B3 = new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`);
export const ENC = new TextEncoder();

export function exactRecord(
  value: unknown,
  keys: readonly string[],
  at: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new TypeError(`${at} has an invalid shape`);
  }
  return record;
}

export function canonicalBase64Bytes(content: string, at: string): Uint8Array {
  // Decode straight into the returned bytes. Re-encoding them is the whole canonical check: it
  // equals `content` only when `content` is the canonical base64 of exactly these bytes.
  const padding = content.endsWith("==") ? 2 : content.endsWith("=") ? 1 : 0;
  const bytes = new Uint8Array(Math.max(0, Math.floor(content.length / 4) * 3 - padding));
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.write(content, "base64");
  if (view.toString("base64") !== content) throw new TypeError(`${at} is not canonical base64`);
  return bytes;
}

function canonicalJsonRecord(
  file: ProjectPublishedFile,
  keys: readonly string[],
  at: string,
): Record<string, unknown> {
  const owned = ownedPublishedJson.get(file);
  if (owned !== undefined) return exactRecord(owned, keys, at);
  const content = file.content;
  let value: unknown;
  try {
    value = JSON.parse(content) as unknown;
  } catch (error) {
    throw new TypeError(`${at} is not JSON`, { cause: error });
  }
  const record = exactRecord(value, keys, at);
  if (canonicalPublicationJson(record) !== content)
    throw new TypeError(`${at} is not canonical JSON`);
  return record;
}

const clientDataIndexes = new WeakMap<
  ProjectPublicationMaterial,
  ReadonlyMap<string, ProjectPublishedFile>
>();

export function clientDataFile(
  publication: BoundProjectPublication,
  id: string,
): ProjectPublishedFile | undefined {
  let index = clientDataIndexes.get(publication.material);
  if (index === undefined) {
    index = new Map(
      publication.material.files
        .filter((file) => file.role === "client-data")
        .map((file) => [file.servedPath, file]),
    );
    clientDataIndexes.set(publication.material, index);
  }
  return B3.test(id) ? index.get(clientDataUrl(id)) : undefined;
}

/**
 * The client data published at `id` with what it is under that id: a `unit`, `record` or record
 * `part` whose id derives from the bytes, or `null` when it is none (corrupt); undefined when absent. Only a
 * file whose binding is not yet known is hashed, under the `expected` domain first: one
 * built from this process's issuer data, or one already verified, is not hashed again. Hashing
 * binds the returned array to its id (`nfUnitIdOf`), so callers only read it.
 */
export function projectClientNfData(
  publication: BoundProjectPublication,
  id: string,
  expected: NfDataBinding["kind"],
): { readonly bytes: Uint8Array; readonly kind: NfDataBinding["kind"] | null } | undefined {
  const file = clientDataFile(publication, id);
  if (file === undefined) return undefined;
  const bytes = projectPublishedFileBytes(file);
  let known = nfDataFiles.get(file);
  if (known === undefined) {
    const kind =
      [
        expected,
        ...(["record", "unit", "part"] as const).filter((other) => other !== expected),
      ].find((candidate) => nfDataIdOf(candidate, bytes) === id) ?? null;
    if (kind === null) return { bytes, kind };
    nfDataFiles.set(file, (known = Object.freeze({ id, kind })));
  }
  return { bytes, kind: known.id === id ? known.kind : null };
}

const serverDataIndexes = new WeakMap<
  ProjectPublicationMaterial,
  ReadonlyMap<string, ProjectPublishedFile>
>();

/**
 * The interpreted server data (record or unit) published under `id`, or `undefined` when the
 * publication holds none. The bytes are as stored; accepted history bound them to `id` at commit.
 */
export function projectServerDataBytes(
  publication: BoundProjectPublication,
  id: string,
): Uint8Array | undefined {
  let index = serverDataIndexes.get(publication.material);
  if (index === undefined) {
    index = new Map(
      publication.material.files
        .filter((file) => file.role === "server-data")
        .map((file) => [file.storageKey, file]),
    );
    serverDataIndexes.set(publication.material, index);
  }
  const file = B3.test(id) ? index.get(serverDataStorageKey(id)) : undefined;
  return file === undefined ? undefined : projectPublishedFileBytes(file);
}

export function projectPublishedFileBytes(file: ProjectPublishedFile): Uint8Array {
  workCount("project-service.published-file.encode");
  return file.encoding === "utf8"
    ? ENC.encode(file.content)
    : canonicalBase64Bytes(file.content, file.storageKey);
}

/** `projectPublishedFileBytes(file).byteLength`, without encoding a UTF-8 file. */
export function projectPublishedFileByteLength(file: ProjectPublishedFile): number {
  return file.encoding === "utf8"
    ? retainedPublishedFileDescriptor(file).byteLength
    : projectPublishedFileBytes(file).byteLength;
}

/**
 * A file's text: a UTF-8 file's stored text, a base64 file's bytes decoded strictly. It equals
 * strictly decoding `projectPublishedFileBytes(file)` for every text without a lone surrogate or a
 * leading BOM, which canonical publication JSON never holds. `publishedFileText` decodes leniently.
 */
export function projectPublishedFileText(file: ProjectPublishedFile): string {
  return file.encoding === "utf8"
    ? file.content
    : DEC_STRICT.decode(projectPublishedFileBytes(file));
}
const DEC_STRICT = new TextDecoder("utf-8", { fatal: true });

/** Roles the serving artifact carries as assets; the others reach the host by other routes. */
export function projectPublishedFileServedAsAsset(file: ProjectPublishedFile): boolean {
  return (
    file.role === "initial-html" ||
    file.role === "browser-asset" ||
    file.role === "client-module" ||
    file.role === "client-data" ||
    file.role === "client-manifest"
  );
}

export function projectPublishedFileDescriptor(
  file: ProjectPublishedFile,
): ProjectPublishedFileDescriptor {
  const padding = file.content.endsWith("==") ? 2 : file.content.endsWith("=") ? 1 : 0;
  return {
    storageKey: file.storageKey,
    servedPath: file.servedPath,
    role: file.role,
    encoding: file.encoding,
    digest: file.digest,
    byteLength:
      file.encoding === "utf8"
        ? Buffer.byteLength(file.content, "utf8")
        : (file.content.length / 4) * 3 - padding,
  };
}

/** Verified immutable files keep their delivery encoding across publication successors. */
export const PUBLICATION_PIECES = new WeakMap<
  ProjectPublishedFile,
  Readonly<{ id: `b3:${string}`; bytes: Uint8Array }>
>();

export function ownStorageKey(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.startsWith("/") ||
    value.includes("\\")
  ) {
    throw new TypeError("publication storageKey is invalid");
  }
  const parts = value.split("/");
  if (parts.some((part) => part.length === 0 || part === "." || part === "..")) {
    throw new TypeError("publication storageKey escapes its immutable record");
  }
  return value;
}

const shapeCheckedPublishedFiles = new WeakSet<ProjectPublishedFile>();

export function ownFile(value: unknown, index: number): ProjectPublishedFile {
  if (shapeCheckedPublishedFiles.has(value as ProjectPublishedFile))
    return value as ProjectPublishedFile;
  const record = exactRecord(
    value,
    ["storageKey", "servedPath", "role", "encoding", "content", "digest"],
    `material.files[${index}]`,
  );
  const storageKey = ownStorageKey(record.storageKey);
  if (
    typeof record.servedPath !== "string" ||
    !record.servedPath.startsWith("/") ||
    record.servedPath.includes("\\") ||
    record.servedPath.split("/").includes("..")
  ) {
    throw new TypeError(`material.files[${index}].servedPath is invalid`);
  }
  if (
    ![
      "initial-html",
      "browser-asset",
      "client-module",
      "client-data",
      "client-debug",
      "client-manifest",
      "server-artifact",
      "server-data",
      "server-piece",
      "style-corpus",
      "http-entries",
      "checkpoint-part",
    ].includes(record.role as string)
  )
    throw new TypeError(`material.files[${index}].role is invalid`);
  if (record.encoding !== "utf8" && record.encoding !== "base64") {
    throw new TypeError(`material.files[${index}].encoding is invalid`);
  }
  if (
    typeof record.content !== "string" ||
    typeof record.digest !== "string" ||
    !B3.test(record.digest)
  ) {
    throw new TypeError(`material.files[${index}] content identity is invalid`);
  }
  if (
    record.role === "client-debug" &&
    (record.encoding !== "utf8" ||
      record.storageKey !== record.servedPath.slice(1) ||
      !isProjectDebugArtifactPath(record.servedPath, record.digest))
  ) {
    throw new TypeError(`material.files[${index}] client debug route is invalid`);
  }
  // Local construction certifies content bytes; path and shape checks still apply, once per
  // frozen file: their outcome depends on its fields alone.
  if (ownedPublishedFiles.has(value as ProjectPublishedFile)) {
    if (Object.isFrozen(value)) shapeCheckedPublishedFiles.add(value as ProjectPublishedFile);
    return value as ProjectPublishedFile;
  }
  const file: ProjectPublishedFile = Object.freeze({
    storageKey,
    servedPath: record.servedPath,
    role: record.role as ProjectPublishedFileRole,
    encoding: record.encoding,
    content: record.content,
    digest: record.digest as ProjectContentDigest,
  });
  // A row read from accepted history sidecars: history hashed its bytes against the id it is
  // carried under (its digest, or an interpreted data file's unit or record id), so a wrong stored
  // byte already refused that load, and its content is the exact text or canonical base64 of them.
  const bytes = historyCarriedFileRows.get(value as object);
  // Its byte length was checked against these bytes; for the UTF-8 text the builder writes, it is
  // the descriptor this file derives.
  const descriptor = historyCarriedDescriptors.get(value as object);
  if (descriptor !== undefined) publishedFileDescriptors.set(file, descriptor);
  if (bytes !== undefined && file.role === "server-piece") {
    // The accepted server artifact decode takes the verified array instead of hashing a copy.
    SERVER_PIECE_FILE_BYTES.set(file, bytes);
    bindContentIdToBytes(bytes, file.digest);
  } else {
    // History hashed these bytes under the unit or record id the file is read by, with the
    // scheme its delivery intent names; neither ownership nor a later read hashes them again.
    const kind = historyCarriedNfKinds.get(value as object);
    if (kind !== undefined) {
      nfDataFiles.set(file, Object.freeze({ id: carriedArtifactIdOf(file), kind }));
    }
    // The newest text file at its storage key, with its piece: a later build of the same file
    // takes it instead of decoding, encoding and hashing the bytes again.
    if (bytes !== undefined && file.encoding === "utf8") {
      const id = carriedArtifactIdOf(file) as `b3:${string}`;
      if (id === file.digest) bindContentIdToBytes(bytes, id);
      PUBLICATION_PIECES.set(file, Object.freeze({ id, bytes }));
      retainTextFile(file);
    }
  }
  shapeCheckedPublishedFiles.add(file);
  return file;
}

/**
 * The most recently used text file built or read from accepted history per storage key, with the
 * publication build that last used it. Its digest names the UTF-8 bytes of its content. A
 * successor file with the same storage key, served path and role is that file when its content
 * string is equal, or its bytes have the same digest (a client module) or the same unit or record
 * id (interpreted data).
 *
 * Each final publication build (`prepareFinalBoundProjectPublicationV2`, one per accepted edit)
 * counts as a build and looks up each file it publishes that no per-object cache hands it, so a
 * file none of the {@link RETAINED_TEXT_FILE_BUILDS} builds before the current one used belongs to
 * a superseded revision or is held by such a cache: a content-addressed key returns only when its
 * content does. Such files are dropped, as is the least recently used past
 * {@link RETAINED_TEXT_FILES_LIMIT}; a dropped file costs only its rebuild. Without the age rule an
 * interpreted record that changes on every edit kept one stale copy per edit (57 KB each in a
 * 64-page project).
 *
 * Content that returns within 4 builds (an undone edit, a restored recent revision) is reused, and
 * older superseded files go; reloading a recent release uses the gateway's retained release and does
 * not rebuild, so the bound does not depend on `RECENT_RELEASES`. A file the map
 * drops is held by nothing else: in a 64-page project after 15 CRUD writes, a 16-build bound held
 * 10.4 MiB that no other object retained.
 */
export const RETAINED_TEXT_FILES = new Map<
  string,
  { readonly file: ProjectPublishedFile; readonly build: number }
>();
const RETAINED_TEXT_FILES_LIMIT = 4096;
const RETAINED_TEXT_FILE_BUILDS = 4;
/** Publication builds started in this process. */
let publicationBuilds = 0;

export function startPublicationBuild(): void {
  publicationBuilds += 1;
}

export function retainTextFile(file: ProjectPublishedFile): ProjectPublishedFile {
  RETAINED_TEXT_FILES.delete(file.storageKey);
  RETAINED_TEXT_FILES.set(file.storageKey, { file, build: publicationBuilds });
  // Insertion order is least recently used first, so the scan stops at the first file to keep.
  for (const [key, entry] of RETAINED_TEXT_FILES) {
    if (
      RETAINED_TEXT_FILES.size <= RETAINED_TEXT_FILES_LIMIT &&
      entry.build >= publicationBuilds - RETAINED_TEXT_FILE_BUILDS
    )
      break;
    RETAINED_TEXT_FILES.delete(key);
  }
  return file;
}

/**
 * Decoded accepted server artifacts by carrier content id, most recently used last.
 * A bound publication's file digests are its bytes' verified content ids, so every reader of one
 * carrier (the final-publication check, activation's shape, entity and serving reads) shares one
 * decode; the producer's own admitted copy is registered when its publication is built. The
 * current, predecessor and a rollback target fit.
 */
const ACCEPTED_SERVER_ARTIFACTS = new Map<ProjectContentDigest, VersionArtifact>();
const ACCEPTED_SERVER_ARTIFACT_LIMIT = 4;

export function retainAcceptedServerArtifact(
  digest: ProjectContentDigest,
  artifact: VersionArtifact,
): VersionArtifact {
  ACCEPTED_SERVER_ARTIFACTS.delete(digest);
  ACCEPTED_SERVER_ARTIFACTS.set(digest, artifact);
  for (const oldest of ACCEPTED_SERVER_ARTIFACTS.keys()) {
    if (ACCEPTED_SERVER_ARTIFACTS.size <= ACCEPTED_SERVER_ARTIFACT_LIMIT) break;
    ACCEPTED_SERVER_ARTIFACTS.delete(oldest);
  }
  return artifact;
}

/**
 * The accepted server artifact a bound publication's carrier holds, decoded once per content id,
 * with its pieces read from the publication's `files`.
 */
export function acceptedServerArtifactOfPublishedFile(
  file: ProjectPublishedFile,
  files: readonly ProjectPublishedFile[],
): VersionArtifact {
  const retained = ACCEPTED_SERVER_ARTIFACTS.get(file.digest);
  if (retained !== undefined) {
    workCount("project-service.accepted-server-artifact.reused");
    return retainAcceptedServerArtifact(file.digest, retained);
  }
  return retainAcceptedServerArtifact(
    file.digest,
    decodeAcceptedServerArtifact(projectPublishedFileBytes(file), projectServerPieceSource(files)),
  );
}

/** The debug route names immutable bytes, scoped beneath one encoded project identity. */
export function isProjectDebugArtifactPath(
  path: string,
  digest?: string,
  projectId?: string,
): boolean {
  const parts = path.split("/");
  if (parts[0] !== "" || parts[1] !== "m" || parts[2] !== "debug" || !parts[3]) return false;
  const canonicalSegment = (part: string): boolean => {
    try {
      return part.length > 0 && encodeURIComponent(decodeURIComponent(part)) === part;
    } catch {
      return false;
    }
  };
  if (
    !parts[3].startsWith("p-") ||
    !canonicalSegment(parts[3].slice(2)) ||
    (projectId !== undefined && parts[3] !== `p-${encodeURIComponent(projectId)}`)
  )
    return false;
  const identity = digest === undefined ? /^b3-[0-9a-f]{32}$/u : undefined;
  if (parts.length === 5 && parts[4]!.endsWith(".map")) {
    const id = parts[4]!.slice(0, -4);
    return digest === undefined ? identity!.test(id) : id === digest.replace(":", "-");
  }
  if (
    parts.length < 7 ||
    parts[4] !== "sources" ||
    (digest === undefined ? !identity!.test(parts[5]!) : parts[5] !== digest.replace(":", "-"))
  )
    return false;
  return parts
    .slice(6)
    .every(
      (part) =>
        canonicalSegment(part) &&
        ![".", ".."].includes(decodeURIComponent(part)) &&
        !/[\\/]/u.test(decodeURIComponent(part)),
    );
}

export const DESCRIPTOR_BLOCK_KIND = "publication-descriptor-block-v2";
/**
 * A descriptor as a block row: `[storageKey, servedPath, role, encoding, digest, byteLength]`, the
 * served path `null` when it equals `/` followed by the storage key. A block is about a third smaller
 * than one of keyed records.
 */
type DescriptorRow = readonly [string, string | null, string, string, string, number];
function descriptorRow(file: ProjectPublishedFileDescriptor): DescriptorRow {
  return [
    file.storageKey,
    file.servedPath === `/${file.storageKey}` ? null : file.servedPath,
    file.role,
    file.encoding,
    file.digest,
    file.byteLength,
  ];
}
export type PublicationDescriptorBlock = Readonly<{
  prefix: number;
  files: readonly ProjectPublishedFileDescriptor[];
  piece: Readonly<{ id: `b3:${string}`; bytes: Uint8Array }>;
}>;

export const byStorageKey = (left: { storageKey: string }, right: { storageKey: string }): number =>
  left.storageKey < right.storageKey ? -1 : left.storageKey > right.storageKey ? 1 : 0;
const digestPrefix = (file: { readonly digest: string }): number =>
  Number.parseInt(file.digest.slice(3, 5), 16);
const sameDescriptor = (
  left: ProjectPublishedFileDescriptor,
  right: ProjectPublishedFileDescriptor,
): boolean => {
  if (left === right) return true;
  const row = descriptorRow(right);
  return descriptorRow(left).every((field, index) => field === row[index]);
};

/**
 * `basis`'s blocks with the `removed` files taken out and the `added` files put in. A block no such
 * file falls in is the basis block; any other is encoded from its files. Over an empty basis every
 * block is encoded, so no block depends on the basis it was derived from.
 */
export function descriptorBlocksOf(
  basis: readonly PublicationDescriptorBlock[],
  added: readonly ProjectPublishedFile[],
  removed: readonly ProjectPublishedFile[],
): readonly PublicationDescriptorBlock[] {
  const touched = new Map<
    number,
    { dropped: Set<string>; put: ProjectPublishedFileDescriptor[] }
  >();
  const touch = (prefix: number) => {
    let entry = touched.get(prefix);
    if (entry === undefined) touched.set(prefix, (entry = { dropped: new Set(), put: [] }));
    return entry;
  };
  for (const file of removed) touch(digestPrefix(file)).dropped.add(file.storageKey);
  for (const file of added)
    touch(digestPrefix(file)).put.push(retainedPublishedFileDescriptor(file));
  const prior = new Map(basis.map((block) => [block.prefix, block]));
  const blocks: PublicationDescriptorBlock[] = [];
  for (const prefix of [...new Set([...prior.keys(), ...touched.keys()])].sort((a, b) => a - b)) {
    const change = touched.get(prefix);
    const block = prior.get(prefix);
    if (change === undefined) {
      blocks.push(block!);
      continue;
    }
    const files = [
      ...(block?.files.filter((file) => !change.dropped.has(file.storageKey)) ?? []),
      ...change.put,
    ].sort(byStorageKey);
    if (files.length === 0) continue;
    // A file rebuilt with an equal descriptor leaves its block's bytes as they were.
    if (
      block !== undefined &&
      block.files.length === files.length &&
      files.every((file, index) => sameDescriptor(file, block.files[index]!))
    ) {
      blocks.push(block);
      continue;
    }
    const artifact = deliveryArtifactNow(DESCRIPTOR_BLOCK_KIND, {
      prefix,
      files: files.map(descriptorRow),
    });
    blocks.push(
      Object.freeze({
        prefix,
        files: Object.freeze(files),
        piece: Object.freeze({
          id: artifact.contentId as `b3:${string}`,
          bytes: artifact.publication.bytes,
        }),
      }),
    );
  }
  return Object.freeze(blocks);
}

/**
 * The material digest: the version and checkpoint ids and the descriptor block ids, which bind
 * every file descriptor, so an edit hashes only the blocks it changed.
 */
export function publicationMaterialDigestOf(
  material: Pick<ProjectPublicationMaterial, "versionId" | "checkpointId">,
  blocks: readonly PublicationDescriptorBlock[],
): ProjectContentDigest {
  return projectPublicationDigestNow({
    versionId: material.versionId,
    checkpointId: material.checkpointId,
    descriptorBlockIds: blocks.map((block) => block.piece.id),
  });
}

/** An artifact over bytes this process encoded; they are never written, so readers share them. */
function bytesArtifact(bytes: Uint8Array): {
  readonly kind: "artifact";
  readonly roots: readonly [];
  readonly bytes: Uint8Array;
} {
  return Object.freeze({
    kind: "artifact" as const,
    roots: Object.freeze([]) as readonly [],
    bytes,
  });
}

export function deliveryArtifactNow(
  kind: string,
  value: unknown,
): { readonly contentId: string; readonly publication: ReturnType<typeof bytesArtifact> } {
  const bytes = ENC.encode(
    canonicalPublicationJson({
      kind,
      revision: 1,
      value,
    }),
  );
  const contentId = hashCanonicalId("b3:", bytes);
  bindContentIdToBytes(bytes, contentId);
  return Object.freeze({
    contentId,
    publication: bytesArtifact(bytes),
  });
}
