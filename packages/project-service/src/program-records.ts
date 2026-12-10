/**
 * Program durable record codecs and identities.
 *
 * Seven closed record kinds live under `.karst/state/programs/`:
 *
 * - revision (immutable): one complete admitted material for one program, its
 *   base revision, the durable selector it was first admitted against and the
 *   ids of its client and server NF records;
 * - unit and NF record (immutable, content-addressed): the canonical
 *   bytes of one interpreted unit or one NF record, shared by every revision that names them;
 * - catalog record (immutable, content-addressed): the stored text of one template instance or
 *   assembly record, named by its `r:` digest from the source text of the revisions that use it;
 * - compatibility (immutable): the verdict for one revision at one exact
 *   accepted-source selector;
 * - program (mutable): the head pointer, the store's only commit point;
 * - suspension (mutable): the suspended (revision, selector) and its
 *   diagnostics, kept apart from the head.
 *
 * Identities are self-verifying: a decoded revision, compatibility, unit,
 * NF record or catalog record whose id does not derive from its content refuses.
 */
import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { nfRecordIdOf, nfUnitIdOf, type NfRecordId, type NfUnitId } from "@karst/atlas";
import { catalogRecordDigestOfTextV1, isCatalogRecordDigestV1 } from "@karst/nf-core";
import {
  parseAcceptedProjectRevisionSelectorV2,
  parseSourceInvocationKeyV1,
  type AcceptedProjectRevisionSelectorV2,
  type SourceInvocationKeyV1,
} from "@karst/authoring/project-history-metadata";
import { ownProgramId, type ProgramId } from "@karst/authoring-surface/program-id";
import { parseProjectInstanceId, type ProjectInstanceId } from "./project-lifecycle.js";

import {
  canonicalJson,
  exactOwnRecord,
  nonNegativeInteger,
  type AtomicEnvelopeCodec,
  type JsonValue,
} from "./atomic-store.js";

export type { AcceptedProjectRevisionSelectorV2, ProjectInstanceId };

export const PROGRAM_STORE_FORMAT = 7 as const;
export const PROGRAM_REVISION_KIND = "program-revision-v2" as const;
export const PROGRAM_COMPATIBILITY_KIND = "program-compatibility-v2" as const;
export const PROGRAM_POINTER_KIND = "program-v2" as const;
export const PROGRAM_SUSPENSION_KIND = "program-suspension-v2" as const;
export const PROGRAM_UNIT_KIND = "program-unit-v2" as const;
export const PROGRAM_NF_RECORD_KIND = "program-nf-record-v3" as const;
export const PROGRAM_CATALOG_RECORD_KIND = "program-catalog-record-v1" as const;

/** Default canonical-JSON bound on one revision's admitted material. */
export const PROGRAM_MATERIAL_MAX_BYTES = 4 * 1024 * 1024;
export const PROGRAM_DIAGNOSTICS_MAX = 64;
export const PROGRAM_DIAGNOSTIC_MESSAGE_MAX_BYTES = 4096;
export const PROGRAM_DIAGNOSTIC_PARAMS_MAX_BYTES = 16 * 1024;
const RECORD_FRAMING_ALLOWANCE_BYTES = 64 * 1024;
const DIAGNOSTIC_RECORD_MAX_BYTES =
  PROGRAM_DIAGNOSTICS_MAX *
    (PROGRAM_DIAGNOSTIC_MESSAGE_MAX_BYTES * 6 + PROGRAM_DIAGNOSTIC_PARAMS_MAX_BYTES + 512) +
  RECORD_FRAMING_ALLOWANCE_BYTES;
const POINTER_RECORD_MAX_BYTES = 4 * 1024;
/**
 * Bound on one stored unit, NF record or catalog record. A unit embeds its module's NF, which can be larger
 * than the source the material bound counts, and its text is JSON inside JSON.
 */
const INTERPRETED_RECORD_MAX_BYTES = 32 * 1024 * 1024;

const REVISION_DOMAIN = "program-revision-v2";
const COMPATIBILITY_DOMAIN = "program-compatibility-v2";

export const PROGRAM_REVISION_ID_PREFIX = "mpr1_b3:" as const;
export const PROGRAM_COMPATIBILITY_ID_PREFIX = "mpc1_b3:" as const;

export type ProgramRevisionId = `mpr1_b3:${string}`;
export type ProgramCompatibilityId = `mpc1_b3:${string}`;
/** `user` is one user's private program; a store admits it only with auth enabled and the user's id. */
export type ProgramScope = "project" | "user";
export type ProgramVerdict = "qualified" | "suspended";

const OWNER_USER_ID_MAX = 256;
const REVISION_ID = /^mpr1_b3:[0-9a-f]{32}$/u;
const COMPATIBILITY_ID = /^mpc1_b3:[0-9a-f]{32}$/u;
const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/u;
const REPAIR_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const REPAIR_ID_MAX = 128;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Injected owner of the admitted material. Material must be a JSON value. */
export interface ProgramMaterialCodec<M> {
  own(value: unknown): M;
  /** Bound on the UTF-8 bytes of the material's canonical JSON. */
  readonly maxCanonicalBytes?: number;
  /** The source texts of the material's modules: a head's catalog records are the ones they name. */
  moduleTexts(material: M): readonly string[];
}

/** Closed diagnostic carried by compatibility and suspension records. */
export interface ProgramDiagnostic {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: {
    readonly id: string;
    readonly params?: { readonly [key: string]: JsonValue };
  };
}

export interface ProgramRevisionRecord<M> {
  readonly format: typeof PROGRAM_STORE_FORMAT;
  readonly recordKind: "program-revision";
  readonly revisionId: ProgramRevisionId;
  readonly programId: ProgramId;
  readonly scope: ProgramScope;
  readonly projectId: ProjectInstanceId;
  readonly baseRevisionId: ProgramRevisionId | null;
  readonly material: M;
  /**
   * The durable selector of the admission that first wrote this record. It is
   * not identity: the same content re-admitted against another selector is
   * the same revision, and per-selector facts live in compatibility records.
   */
  readonly admittedAgainst: AcceptedProjectRevisionSelectorV2;
  /**
   * The NF records of the revision's admitted client and server projections, stored with
   * their units before the revision. Not identity, like `admittedAgainst`: the record
   * of the admission that first wrote this revision.
   */
  readonly interpreted: ProgramInterpretedIdsV1;
  /**
   * Who wrote the revision: an author's save (create, update, restore, generation), or program
   * requalification writing the head's qualified successor of unchanged source.
   * Not identity, like `admittedAgainst`: the writer that first stored this revision.
   */
  readonly origin: ProgramRevisionOrigin;
  /**
   * The source-target save that wrote the revision, or null (requalification, a program tool):
   * the program target's `lookupInvocation` walks the chain for it. Identity: a save under
   * another key never reuses a revision record another save wrote, and its retry under the same
   * key derives the same id.
   */
  readonly invocation: SourceInvocationKeyV1 | null;
}

export type ProgramRevisionOrigin = "author" | "requalification";

/** One revision's NF record ids, one per projection. */
export interface ProgramInterpretedIdsV1 {
  readonly client: NfRecordId;
  readonly server: NfRecordId;
}

/** One stored unit: its canonical JSON text, whose UTF-8 bytes `unitId` names. */
export interface ProgramUnitRecord {
  readonly format: typeof PROGRAM_STORE_FORMAT;
  readonly recordKind: "program-unit";
  readonly unitId: NfUnitId;
  readonly text: string;
}

/** One stored NF record: its canonical JSON text, whose UTF-8 bytes `recordId` names. */
export interface ProgramNfRecord {
  readonly format: typeof PROGRAM_STORE_FORMAT;
  readonly recordKind: "program-nf-record";
  readonly recordId: NfRecordId;
  readonly text: string;
}

/** One stored catalog record: its text, whose `catalogRecordDigestOfTextV1` is `digest`. */
export interface ProgramCatalogRecord {
  readonly format: typeof PROGRAM_STORE_FORMAT;
  readonly recordKind: "program-catalog-record";
  readonly digest: string;
  readonly text: string;
}

export interface ProgramCompatibilityRecord {
  readonly format: typeof PROGRAM_STORE_FORMAT;
  readonly recordKind: "program-compatibility";
  readonly compatibilityId: ProgramCompatibilityId;
  readonly programId: ProgramId;
  readonly projectId: ProjectInstanceId;
  readonly revisionId: ProgramRevisionId;
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly verdict: ProgramVerdict;
  /** Empty exactly when qualified; at least one when suspended. */
  readonly diagnostics: readonly ProgramDiagnostic[];
}

export interface ProgramPointerRecord {
  readonly format: typeof PROGRAM_STORE_FORMAT;
  readonly recordKind: "program";
  readonly programId: ProgramId;
  readonly projectId: ProjectInstanceId;
  readonly scope: ProgramScope;
  /**
   * The user a `user` program belongs to: present exactly when `scope` is `user`. Not revision
   * identity: a Program ID has one owner for life.
   */
  readonly ownerUserId?: string;
  readonly rowRevision: number;
  readonly headRevisionId: ProgramRevisionId;
  readonly name?: string;
}

export interface ProgramSuspension {
  readonly revisionId: ProgramRevisionId;
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly diagnostics: readonly ProgramDiagnostic[];
}

export interface ProgramSuspensionRecord {
  readonly format: typeof PROGRAM_STORE_FORMAT;
  readonly recordKind: "program-suspension";
  readonly programId: ProgramId;
  readonly projectId: ProjectInstanceId;
  readonly rowRevision: number;
  /** Null after an explicit clear. */
  readonly suspended: ProgramSuspension | null;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const entry of Object.values(value)) deepFreeze(entry);
    Object.freeze(value);
  }
  return value;
}

function utf8Length(value: string): number {
  return encoder.encode(value).byteLength;
}

export function ownProgramName(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || utf8Length(value) > 128) {
    throw new TypeError("program name must be a non-empty string of at most 128 UTF-8 bytes");
  }
  return value;
}

export function ownProgramRevisionId(
  value: unknown,
  at = "program revision id",
): ProgramRevisionId {
  if (typeof value !== "string" || !REVISION_ID.test(value)) {
    throw new TypeError(`${at} must be an exact program revision identity`);
  }
  return value as ProgramRevisionId;
}

function ownCompatibilityId(value: unknown, at: string): ProgramCompatibilityId {
  if (typeof value !== "string" || !COMPATIBILITY_ID.test(value)) {
    throw new TypeError(`${at} must be an exact program compatibility identity`);
  }
  return value as ProgramCompatibilityId;
}

export function ownProgramScope(value: unknown, at = "program scope"): ProgramScope {
  if (value !== "project" && value !== "user") throw new TypeError(`${at} must be project or user`);
  return value;
}

export function ownProgramOwnerUserId(value: unknown, at = "program owner"): string {
  if (typeof value !== "string" || value.length === 0 || utf8Length(value) > OWNER_USER_ID_MAX) {
    throw new TypeError(`${at} must be a user id of 1..${OWNER_USER_ID_MAX} UTF-8 bytes`);
  }
  return value;
}

/** The owner a program of `scope` carries: a user id exactly when `scope` is `user`. */
export function ownProgramOwner(
  scope: ProgramScope,
  value: unknown,
  at = "program",
): string | undefined {
  if (scope === "user") return ownProgramOwnerUserId(value, `${at}.ownerUserId`);
  if (value !== undefined) throw new TypeError(`${at}: a project program has no owner`);
  return undefined;
}

export function ownProgramProjectId(value: unknown, at = "program projectId"): ProjectInstanceId {
  const parsed = parseProjectInstanceId(value);
  if (!parsed.ok) throw new TypeError(`${at} must be an exact project instance identity`);
  return parsed.value;
}

function ownSelector(value: unknown, at: string): AcceptedProjectRevisionSelectorV2 {
  exactOwnRecord(value, ["acceptedRevisionId", "acceptedRecordId"], [], at);
  return parseAcceptedProjectRevisionSelectorV2(value);
}

/** Own a JSON value by its canonical text, bounded; returns a fresh frozen copy. */
function ownBoundedJson(value: unknown, maxBytes: number, at: string): JsonValue {
  let text: string;
  try {
    text = canonicalJson(value);
  } catch (error) {
    throw new TypeError(`${at} must be a JSON value`, { cause: error });
  }
  if (utf8Length(text) > maxBytes) throw new TypeError(`${at} exceeds ${maxBytes} canonical bytes`);
  const copy = JSON.parse(text) as JsonValue;
  if (canonicalJson(copy) !== text) throw new TypeError(`${at} does not round-trip as JSON`);
  return deepFreeze(copy);
}

export function ownProgramDiagnostic(value: unknown, at = "program diagnostic"): ProgramDiagnostic {
  const row = exactOwnRecord(value, ["code", "fault", "message", "repair"], [], at);
  if (typeof row.code !== "string" || !DIAGNOSTIC_CODE.test(row.code)) {
    throw new TypeError(`${at}.code must be a KST_ diagnostic code`);
  }
  if (row.fault !== "user" && row.fault !== "system")
    throw new TypeError(`${at}.fault must be user or system`);
  if (
    typeof row.message !== "string" ||
    row.message.length === 0 ||
    utf8Length(row.message) > PROGRAM_DIAGNOSTIC_MESSAGE_MAX_BYTES
  ) {
    throw new TypeError(
      `${at}.message must be 1..${PROGRAM_DIAGNOSTIC_MESSAGE_MAX_BYTES} UTF-8 bytes`,
    );
  }
  const repair = exactOwnRecord(row.repair, ["id"], ["params"], `${at}.repair`);
  if (
    typeof repair.id !== "string" ||
    repair.id.length > REPAIR_ID_MAX ||
    !REPAIR_ID.test(repair.id)
  ) {
    throw new TypeError(`${at}.repair.id must be a kebab-case repair id`);
  }
  let params: { readonly [key: string]: JsonValue } | undefined;
  if (Object.hasOwn(repair, "params")) {
    const owned = ownBoundedJson(
      repair.params,
      PROGRAM_DIAGNOSTIC_PARAMS_MAX_BYTES,
      `${at}.repair.params`,
    );
    if (owned === null || typeof owned !== "object" || Array.isArray(owned)) {
      throw new TypeError(`${at}.repair.params must be an object`);
    }
    params = owned as { readonly [key: string]: JsonValue };
  }
  return Object.freeze({
    code: row.code,
    fault: row.fault,
    message: row.message,
    repair: Object.freeze({ id: repair.id, ...(params === undefined ? {} : { params }) }),
  });
}

export function ownProgramDiagnostics(
  value: unknown,
  at = "program diagnostics",
): readonly ProgramDiagnostic[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  if (value.length > PROGRAM_DIAGNOSTICS_MAX) {
    throw new TypeError(`${at} exceeds ${PROGRAM_DIAGNOSTICS_MAX} entries`);
  }
  return Object.freeze(value.map((entry, index) => ownProgramDiagnostic(entry, `${at}[${index}]`)));
}

export function ownProgramVerdict(
  verdict: unknown,
  diagnostics: unknown,
  at: string,
): {
  readonly verdict: ProgramVerdict;
  readonly diagnostics: readonly ProgramDiagnostic[];
} {
  if (verdict !== "qualified" && verdict !== "suspended")
    throw new TypeError(`${at}.verdict is invalid`);
  const owned = ownProgramDiagnostics(diagnostics, `${at}.diagnostics`);
  if (verdict === "qualified" && owned.length !== 0) {
    throw new TypeError(`${at}: a qualified verdict carries no diagnostics`);
  }
  if (verdict === "suspended" && owned.length === 0) {
    throw new TypeError(`${at}: a suspended verdict carries at least one diagnostic`);
  }
  return Object.freeze({ verdict, diagnostics: owned });
}

function idBytes(domain: string, fields: Record<string, JsonValue>): Uint8Array {
  return encoder.encode(canonicalJson({ domain, ...fields }));
}

/**
 * Revision identity: program, scope, project, base, canonical material and the saving invocation's
 * key. The admission selector is deliberately excluded (see `admittedAgainst`).
 */
export function programRevisionId(input: {
  readonly programId: ProgramId;
  readonly scope: ProgramScope;
  readonly projectId: ProjectInstanceId;
  readonly baseRevisionId: ProgramRevisionId | null;
  readonly material: unknown;
  readonly invocation: SourceInvocationKeyV1 | null;
}): ProgramRevisionId {
  return hashCanonicalId(
    PROGRAM_REVISION_ID_PREFIX,
    idBytes(REVISION_DOMAIN, {
      programId: input.programId,
      scope: input.scope,
      projectId: input.projectId,
      baseRevisionId: input.baseRevisionId,
      material: input.material as JsonValue,
      invocation: input.invocation as JsonValue,
    }),
  );
}

/** Compatibility identity: one revision at one exact accepted selector. */
export function programCompatibilityId(
  revisionId: ProgramRevisionId,
  selector: AcceptedProjectRevisionSelectorV2,
): ProgramCompatibilityId {
  return hashCanonicalId(
    PROGRAM_COMPATIBILITY_ID_PREFIX,
    idBytes(COMPATIBILITY_DOMAIN, {
      revisionId,
      acceptedRevisionId: selector.acceptedRevisionId,
      acceptedRecordId: selector.acceptedRecordId,
    }),
  );
}

function recordHeader(row: Record<string, unknown>, recordKind: string, at: string): void {
  if (row.format !== PROGRAM_STORE_FORMAT || row.recordKind !== recordKind) {
    throw new TypeError(`${at} format or kind is invalid`);
  }
}

/**
 * Materials and revision records this module owned, by the codec that owned them. Each is deeply
 * frozen, so owning it again (a save owns its candidate, a write encodes its payload, a read
 * returns it) returns it without validating, re-serializing or re-hashing it. A value decoded from
 * storage is a new value and is verified.
 */
const ownedMaterials = new WeakMap<object, ProgramMaterialCodec<unknown>>();
const ownedRevisionRecords = new WeakMap<object, ProgramMaterialCodec<unknown>>();

function ownedBy(
  owned: WeakMap<object, ProgramMaterialCodec<unknown>>,
  value: unknown,
  codec: ProgramMaterialCodec<unknown>,
): boolean {
  return typeof value === "object" && value !== null && owned.get(value) === codec;
}

/** Freeze every nested object, including ones under an already frozen parent. */
function deepFreezeAll<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) deepFreezeAll(entry);
    Object.freeze(value);
  }
  return value;
}

/**
 * Own a material value and its canonical bytes. The material owner must accept
 * its own canonical JSON copy and return the same canonical text, so what is
 * stored is exactly what a later read reconstructs.
 */
export function ownProgramMaterial<M>(
  codec: ProgramMaterialCodec<M>,
  value: unknown,
  at = "program material",
): M {
  if (ownedBy(ownedMaterials, value, codec)) return value as M;
  const maxBytes = codec.maxCanonicalBytes ?? PROGRAM_MATERIAL_MAX_BYTES;
  const first = codec.own(value);
  const text = canonicalJson(first);
  if (utf8Length(text) > maxBytes) throw new TypeError(`${at} exceeds ${maxBytes} canonical bytes`);
  const reowned = codec.own(JSON.parse(text));
  if (canonicalJson(reowned) !== text)
    throw new TypeError(`${at} does not round-trip through its canonical JSON`);
  const owned = deepFreezeAll(reowned);
  if (typeof owned === "object" && owned !== null) ownedMaterials.set(owned, codec);
  return owned;
}

export function ownProgramRevisionRecord<M>(
  codec: ProgramMaterialCodec<M>,
  value: unknown,
): ProgramRevisionRecord<M> {
  if (ownedBy(ownedRevisionRecords, value, codec)) return value as ProgramRevisionRecord<M>;
  const at = "program revision";
  const row = exactOwnRecord(
    value,
    [
      "format",
      "recordKind",
      "revisionId",
      "programId",
      "scope",
      "projectId",
      "baseRevisionId",
      "material",
      "admittedAgainst",
      "interpreted",
      "origin",
      "invocation",
    ],
    [],
    at,
  );
  recordHeader(row, "program-revision", at);
  const revisionId = ownProgramRevisionId(row.revisionId, `${at}.revisionId`);
  const programId = ownProgramId(row.programId, `${at}.programId`);
  const scope = ownProgramScope(row.scope, `${at}.scope`);
  const projectId = ownProgramProjectId(row.projectId, `${at}.projectId`);
  const baseRevisionId =
    row.baseRevisionId === null
      ? null
      : ownProgramRevisionId(row.baseRevisionId, `${at}.baseRevisionId`);
  const material = ownProgramMaterial(codec, row.material, `${at}.material`);
  const admittedAgainst = ownSelector(row.admittedAgainst, `${at}.admittedAgainst`);
  const interpreted = ownInterpretedIds(row.interpreted, `${at}.interpreted`);
  if (row.origin !== "author" && row.origin !== "requalification")
    throw new TypeError(`${at}.origin must be author or requalification`);
  const origin: ProgramRevisionOrigin = row.origin;
  const invocation = row.invocation === null ? null : parseSourceInvocationKeyV1(row.invocation);
  if (
    programRevisionId({ programId, scope, projectId, baseRevisionId, material, invocation }) !==
    revisionId
  ) {
    throw new TypeError(`${at} id does not derive from its content`);
  }
  const record: ProgramRevisionRecord<M> = deepFreeze({
    format: PROGRAM_STORE_FORMAT,
    recordKind: "program-revision",
    revisionId,
    programId,
    scope,
    projectId,
    baseRevisionId,
    material,
    admittedAgainst,
    interpreted,
    origin,
    invocation,
  });
  ownedRevisionRecords.set(record, codec);
  return record;
}

function ownNfRecordId(value: unknown, at: string): NfRecordId {
  if (!isCanonicalId("b3:", value)) throw new TypeError(`${at} must be a b3 NF record id`);
  return value as string as NfRecordId;
}

function ownInterpretedIds(value: unknown, at: string): ProgramInterpretedIdsV1 {
  const row = exactOwnRecord(value, ["client", "server"], [], at);
  return Object.freeze({
    client: ownNfRecordId(row.client, `${at}.client`),
    server: ownNfRecordId(row.server, `${at}.server`),
  });
}

function ownInterpretedText(
  value: unknown,
  at: string,
): { readonly text: string; readonly bytes: Uint8Array } {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${at} must be non-empty canonical JSON text`);
  return { text: value, bytes: encoder.encode(value) };
}

/**
 * Unit and NF records whose id is bound to their text: built from this process's issuer data
 * or owned once. They are frozen, so owning one again (a write encodes its
 * payload) does not hash it again; a record decoded from storage is a new value and is verified.
 */
const boundInterpretedRecords = new WeakSet<
  ProgramUnitRecord | ProgramNfRecord | ProgramCatalogRecord
>();

function bound<T extends ProgramUnitRecord | ProgramNfRecord | ProgramCatalogRecord>(record: T): T {
  Object.freeze(record);
  boundInterpretedRecords.add(record);
  return record;
}

/** The stored record of a unit this process's issuer produced: its id is not re-hashed. */
export function issuedProgramUnitRecord(unitId: NfUnitId, text: string): ProgramUnitRecord {
  if (!isCanonicalId("b3:", unitId) || text.length === 0)
    throw new TypeError("program unit is not an issued unit");
  return bound({
    format: PROGRAM_STORE_FORMAT,
    recordKind: "program-unit",
    unitId,
    text,
  });
}

/**
 * A stored NF record's text: its root's canonical JSON, then each host-binding part's on its own
 * line. Canonical JSON holds no raw newline, so the lines are exactly the root and its parts.
 */
export function programNfRecordText(
  recordBytes: Uint8Array,
  parts: ReadonlyMap<string, Uint8Array>,
): string {
  return [recordBytes, ...parts.values()].map((bytes) => decoder.decode(bytes)).join("\n");
}

/** The root bytes and the parts by content id of a stored NF record's text. */
export function programNfRecordOfText(text: string): {
  readonly bytes: Uint8Array;
  readonly parts: ReadonlyMap<`b3:${string}`, Uint8Array>;
} {
  const [root, ...lines] = text.split("\n");
  return {
    bytes: encoder.encode(root),
    parts: new Map(
      lines.map((line) => {
        const bytes = encoder.encode(line);
        return [hashCanonicalId("b3:", bytes) as `b3:${string}`, bytes] as const;
      }),
    ),
  };
}

/** The stored record of an NF record this process's issuer produced (`programNfRecordText`). */
export function issuedProgramNfRecord(recordId: NfRecordId, text: string): ProgramNfRecord {
  if (!isCanonicalId("b3:", recordId) || text.length === 0) {
    throw new TypeError("program NF record is not an issued record");
  }
  return bound({
    format: PROGRAM_STORE_FORMAT,
    recordKind: "program-nf-record",
    recordId,
    text,
  });
}

export function ownProgramUnitRecord(value: unknown): ProgramUnitRecord {
  if (
    boundInterpretedRecords.has(value as ProgramUnitRecord) &&
    (value as ProgramUnitRecord).recordKind === "program-unit"
  )
    return value as ProgramUnitRecord;
  const at = "program unit";
  const row = exactOwnRecord(value, ["format", "recordKind", "unitId", "text"], [], at);
  recordHeader(row, "program-unit", at);
  const { text, bytes } = ownInterpretedText(row.text, `${at}.text`);
  if (row.unitId !== nfUnitIdOf(bytes))
    throw new TypeError(`${at} id does not derive from its bytes`);
  return bound({
    format: PROGRAM_STORE_FORMAT,
    recordKind: "program-unit",
    unitId: row.unitId as NfUnitId,
    text,
  });
}

export function ownProgramNfRecord(value: unknown): ProgramNfRecord {
  if (
    boundInterpretedRecords.has(value as ProgramNfRecord) &&
    (value as ProgramNfRecord).recordKind === "program-nf-record"
  ) {
    return value as ProgramNfRecord;
  }
  const at = "program NF record";
  const row = exactOwnRecord(value, ["format", "recordKind", "recordId", "text"], [], at);
  recordHeader(row, "program-nf-record", at);
  const { text } = ownInterpretedText(row.text, `${at}.text`);
  // The id names the root line; a reader hashes each part line to the id the root names it by.
  if (row.recordId !== nfRecordIdOf(programNfRecordOfText(text).bytes))
    throw new TypeError(`${at} id does not derive from its bytes`);
  return bound({
    format: PROGRAM_STORE_FORMAT,
    recordKind: "program-nf-record",
    recordId: row.recordId as NfRecordId,
    text,
  });
}

/** The stored record of a catalog record whose digest the caller verified against `text`. */
export function verifiedProgramCatalogRecord(digest: string, text: string): ProgramCatalogRecord {
  return bound({
    format: PROGRAM_STORE_FORMAT,
    recordKind: "program-catalog-record",
    digest,
    text,
  });
}

export function ownProgramCatalogRecord(value: unknown): ProgramCatalogRecord {
  if (
    boundInterpretedRecords.has(value as ProgramCatalogRecord) &&
    (value as ProgramCatalogRecord).recordKind === "program-catalog-record"
  ) {
    return value as ProgramCatalogRecord;
  }
  const at = "program catalog record";
  const row = exactOwnRecord(value, ["format", "recordKind", "digest", "text"], [], at);
  recordHeader(row, "program-catalog-record", at);
  if (typeof row.digest !== "string" || !isCatalogRecordDigestV1(row.digest))
    throw new TypeError(`${at}.digest must be a catalog record digest`);
  const text = row.text;
  if (typeof text !== "string" || text.length === 0)
    throw new TypeError(`${at}.text must be non-empty canonical JSON text`);
  if (catalogRecordDigestOfTextV1(text) !== row.digest)
    throw new TypeError(`${at} digest does not derive from its text`);
  return verifiedProgramCatalogRecord(row.digest, text);
}

export function ownProgramCompatibilityRecord(value: unknown): ProgramCompatibilityRecord {
  const at = "program compatibility";
  const row = exactOwnRecord(
    value,
    [
      "format",
      "recordKind",
      "compatibilityId",
      "programId",
      "projectId",
      "revisionId",
      "selector",
      "verdict",
      "diagnostics",
    ],
    [],
    at,
  );
  recordHeader(row, "program-compatibility", at);
  const compatibilityId = ownCompatibilityId(row.compatibilityId, `${at}.compatibilityId`);
  const programId = ownProgramId(row.programId, `${at}.programId`);
  const projectId = ownProgramProjectId(row.projectId, `${at}.projectId`);
  const revisionId = ownProgramRevisionId(row.revisionId, `${at}.revisionId`);
  const selector = ownSelector(row.selector, `${at}.selector`);
  const verdict = ownProgramVerdict(row.verdict, row.diagnostics, at);
  if (programCompatibilityId(revisionId, selector) !== compatibilityId) {
    throw new TypeError(`${at} id does not derive from its revision and selector`);
  }
  return Object.freeze({
    format: PROGRAM_STORE_FORMAT,
    recordKind: "program-compatibility",
    compatibilityId,
    programId,
    projectId,
    revisionId,
    selector,
    verdict: verdict.verdict,
    diagnostics: verdict.diagnostics,
  });
}

export function ownProgramPointerRecord(value: unknown): ProgramPointerRecord {
  const at = "program";
  const row = exactOwnRecord(
    value,
    ["format", "recordKind", "programId", "projectId", "scope", "rowRevision", "headRevisionId"],
    ["name", "ownerUserId"],
    at,
  );
  recordHeader(row, "program", at);
  const scope = ownProgramScope(row.scope, `${at}.scope`);
  const ownerUserId = ownProgramOwner(scope, row.ownerUserId, at);
  return Object.freeze({
    format: PROGRAM_STORE_FORMAT,
    recordKind: "program",
    programId: ownProgramId(row.programId, `${at}.programId`),
    projectId: ownProgramProjectId(row.projectId, `${at}.projectId`),
    scope,
    ...(ownerUserId === undefined ? {} : { ownerUserId }),
    rowRevision: nonNegativeInteger(row.rowRevision, `${at}.rowRevision`),
    headRevisionId: ownProgramRevisionId(row.headRevisionId, `${at}.headRevisionId`),
    ...(row.name === undefined ? {} : { name: ownProgramName(row.name) }),
  });
}

export function ownProgramSuspensionRecord(value: unknown): ProgramSuspensionRecord {
  const at = "program suspension";
  const row = exactOwnRecord(
    value,
    ["format", "recordKind", "programId", "projectId", "rowRevision", "suspended"],
    [],
    at,
  );
  recordHeader(row, "program-suspension", at);
  let suspended: ProgramSuspension | null = null;
  if (row.suspended !== null) {
    const entry = exactOwnRecord(
      row.suspended,
      ["revisionId", "selector", "diagnostics"],
      [],
      `${at}.suspended`,
    );
    const diagnostics = ownProgramDiagnostics(entry.diagnostics, `${at}.suspended.diagnostics`);
    if (diagnostics.length === 0)
      throw new TypeError(`${at}.suspended carries at least one diagnostic`);
    suspended = Object.freeze({
      revisionId: ownProgramRevisionId(entry.revisionId, `${at}.suspended.revisionId`),
      selector: ownSelector(entry.selector, `${at}.suspended.selector`),
      diagnostics,
    });
  }
  return Object.freeze({
    format: PROGRAM_STORE_FORMAT,
    recordKind: "program-suspension",
    programId: ownProgramId(row.programId, `${at}.programId`),
    projectId: ownProgramProjectId(row.projectId, `${at}.projectId`),
    rowRevision: nonNegativeInteger(row.rowRevision, `${at}.rowRevision`),
    suspended,
  });
}

export interface ProgramCodecs<M> {
  readonly revision: AtomicEnvelopeCodec<ProgramRevisionRecord<M>>;
  readonly compatibility: AtomicEnvelopeCodec<ProgramCompatibilityRecord>;
  readonly pointer: AtomicEnvelopeCodec<ProgramPointerRecord>;
  readonly suspension: AtomicEnvelopeCodec<ProgramSuspensionRecord>;
  readonly unit: AtomicEnvelopeCodec<ProgramUnitRecord>;
  readonly nfRecord: AtomicEnvelopeCodec<ProgramNfRecord>;
  readonly catalogRecord: AtomicEnvelopeCodec<ProgramCatalogRecord>;
}

export function programCodecs<M>(material: ProgramMaterialCodec<M>): ProgramCodecs<M> {
  const materialBytes = material.maxCanonicalBytes ?? PROGRAM_MATERIAL_MAX_BYTES;
  if (!Number.isSafeInteger(materialBytes) || materialBytes <= 0) {
    throw new TypeError("program material bound must be a positive safe integer");
  }
  return Object.freeze({
    revision: Object.freeze({
      format: PROGRAM_STORE_FORMAT,
      kind: PROGRAM_REVISION_KIND,
      maxBytes: materialBytes + RECORD_FRAMING_ALLOWANCE_BYTES,
      own: (value: unknown) => ownProgramRevisionRecord(material, value),
    }),
    compatibility: Object.freeze({
      format: PROGRAM_STORE_FORMAT,
      kind: PROGRAM_COMPATIBILITY_KIND,
      maxBytes: DIAGNOSTIC_RECORD_MAX_BYTES,
      own: ownProgramCompatibilityRecord,
    }),
    pointer: Object.freeze({
      format: PROGRAM_STORE_FORMAT,
      kind: PROGRAM_POINTER_KIND,
      maxBytes: POINTER_RECORD_MAX_BYTES,
      own: ownProgramPointerRecord,
    }),
    suspension: Object.freeze({
      format: PROGRAM_STORE_FORMAT,
      kind: PROGRAM_SUSPENSION_KIND,
      maxBytes: DIAGNOSTIC_RECORD_MAX_BYTES,
      own: ownProgramSuspensionRecord,
    }),
    unit: Object.freeze({
      format: PROGRAM_STORE_FORMAT,
      kind: PROGRAM_UNIT_KIND,
      maxBytes: INTERPRETED_RECORD_MAX_BYTES,
      own: ownProgramUnitRecord,
    }),
    nfRecord: Object.freeze({
      format: PROGRAM_STORE_FORMAT,
      kind: PROGRAM_NF_RECORD_KIND,
      maxBytes: INTERPRETED_RECORD_MAX_BYTES,
      own: ownProgramNfRecord,
    }),
    catalogRecord: Object.freeze({
      format: PROGRAM_STORE_FORMAT,
      kind: PROGRAM_CATALOG_RECORD_KIND,
      maxBytes: INTERPRETED_RECORD_MAX_BYTES,
      own: ownProgramCatalogRecord,
    }),
  });
}
