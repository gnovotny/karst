import { hashCanonicalId, isCanonicalId, uvarint } from "@karst/crypto";
import {
  decodeSourceCompleteAcceptedTransitionV3,
  type SourceCompleteAcceptedTransitionV3,
} from "@karst/atlas";
import {
  admitCanonicalAdmissionAssessmentV2,
  decodeAdmissionAssessmentV2,
  decodeAcceptedProjectRevisionV3,
  decodeProjectDeliveryIntentRootV4,
  validateAcceptedProjectRevisionV3,
} from "../project-revision-codecs.js";
import { retainedAcceptedHistoryObjectPayload, type AcceptedHistoryObjectV1 } from "./objects.js";
import type {
  AdmissionAssessmentV2,
  AcceptedProjectRevisionV3,
  ProjectDeliveryIntentRootV4,
} from "../project-revision-values.js";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const EXACT_CODEC_LIMIT = 4 * 1024 * 1024;
const EXACT_TEXT_LIMIT = 16 * 1024 * 1024;
const OWNED_FINAL_WAL_BYTES_V3 = new WeakMap<object, Uint8Array>();
const exactConcat = (parts: readonly Uint8Array[]): Uint8Array => {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result;
};
const exactEqual = (left: Uint8Array, right: Uint8Array): boolean =>
  left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);

class ExactWriter {
  private readonly parts: Uint8Array[] = [];

  uint(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new TypeError("canonical integer is invalid");
    this.parts.push(uvarint(value));
  }

  text(value: string, field = "text"): void {
    if (typeof value !== "string" || value.length === 0)
      throw new TypeError(`${field} must be non-empty`);
    const bytes = textEncoder.encode(value);
    if (bytes.byteLength > EXACT_TEXT_LIMIT || textDecoder.decode(bytes) !== value) {
      throw new TypeError(`${field} is not bounded strict UTF-8`);
    }
    this.uint(bytes.byteLength);
    this.parts.push(bytes);
  }

  optionalText(value: string | null, field: string): void {
    this.parts.push(Uint8Array.of(value === null ? 0 : 1));
    if (value !== null) this.text(value, field);
  }

  bytes(value: Uint8Array, field = "bytes"): void {
    if (!(value instanceof Uint8Array) || value.byteLength > EXACT_TEXT_LIMIT) {
      throw new TypeError(`${field} is invalid or too large`);
    }
    this.uint(value.byteLength);
    this.parts.push(new Uint8Array(value));
  }

  tag(present: boolean): void {
    this.parts.push(Uint8Array.of(present ? 1 : 0));
  }

  finish(max = EXACT_CODEC_LIMIT): Uint8Array {
    if (this.parts.reduce((sum, part) => sum + part.byteLength, 0) > max)
      throw new RangeError("canonical record exceeds limit");
    return exactConcat(this.parts);
  }
}

class ExactReader {
  private offset = 0;

  constructor(private readonly canonical: Uint8Array) {
    if (!(canonical instanceof Uint8Array) || canonical.byteLength > EXACT_CODEC_LIMIT) {
      throw new RangeError("canonical record exceeds limit");
    }
  }

  uint(max = Number.MAX_SAFE_INTEGER): number {
    const start = this.offset;
    let value = 0;
    let multiplier = 1;
    for (let count = 0; count < 10; count += 1) {
      const byte = this.take(1)[0]!;
      const low = byte & 0x7f;
      if (
        multiplier > Number.MAX_SAFE_INTEGER ||
        low * multiplier > Number.MAX_SAFE_INTEGER - value
      ) {
        throw new TypeError("canonical integer overflows");
      }
      value += low * multiplier;
      if ((byte & 0x80) === 0) {
        if (uvarint(value).byteLength !== this.offset - start)
          throw new TypeError("canonical integer is not minimal");
        if (value > max) throw new RangeError("canonical integer exceeds limit");
        return value;
      }
      multiplier *= 128;
    }
    throw new TypeError("canonical integer is too long");
  }

  text(field = "text"): string {
    const length = this.uint(Math.min(EXACT_TEXT_LIMIT, this.canonical.byteLength - this.offset));
    const bytes = this.take(length);
    // A fatal decode that keeps a BOM (`ignoreBOM`) re-encodes to exactly its input.
    const value = textDecoder.decode(bytes);
    if (value.length === 0) throw new TypeError(`${field} must be non-empty`);
    return value;
  }

  optionalText(field: string): string | null {
    const tag = this.take(1)[0]!;
    if (tag === 0) return null;
    if (tag !== 1) throw new TypeError(`invalid ${field} presence tag`);
    return this.text(field);
  }

  bytes(): Uint8Array {
    const length = this.uint(Math.min(EXACT_TEXT_LIMIT, this.canonical.byteLength - this.offset));
    return new Uint8Array(this.take(length));
  }

  tag(): boolean {
    const tag = this.take(1)[0]!;
    if (tag !== 0 && tag !== 1) throw new TypeError("invalid canonical presence tag");
    return tag === 1;
  }

  done(): void {
    if (this.offset !== this.canonical.byteLength)
      throw new TypeError("canonical record has trailing bytes");
  }

  private take(length: number): Uint8Array {
    if (length < 0 || this.offset + length > this.canonical.byteLength) {
      throw new TypeError("truncated canonical record");
    }
    const value = this.canonical.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }
}

const exactDomain = (writer: ExactWriter, domain: string): void => {
  writer.text(domain, "codec domain");
  writer.uint(1);
};
const SCHEMA_DOMAIN = "accepted-history-schema-selection-v6";
const SCHEMA_HISTORY = "source-complete-incremental-basis+authored-sites/6";

export interface AcceptedHistorySchemaCodec {
  readonly revision: 6;
  readonly history: typeof SCHEMA_HISTORY;
  readonly mode: "offline" | "serving";
  readonly nativeFilesystem: boolean;
}

export const encodeAcceptedHistorySchema = (value: AcceptedHistorySchemaCodec): Uint8Array => {
  if (
    value.revision !== 6 ||
    value.history !== SCHEMA_HISTORY ||
    (value.mode !== "offline" && value.mode !== "serving") ||
    typeof value.nativeFilesystem !== "boolean"
  ) {
    throw new TypeError("unsupported accepted history schema selection");
  }
  const writer = new ExactWriter();
  exactDomain(writer, SCHEMA_DOMAIN);
  writer.uint(6);
  writer.uint(value.mode === "offline" ? 0 : 1);
  writer.uint(value.nativeFilesystem ? 1 : 0);
  return writer.finish();
};

export const decodeAcceptedHistorySchema = (bytes: Uint8Array): AcceptedHistorySchemaCodec => {
  const reader = new ExactReader(bytes);
  const domain = reader.text("codec domain");
  if (domain !== SCHEMA_DOMAIN || reader.uint(1) !== 1) {
    throw new TypeError("unsupported accepted history schema selection codec revision");
  }
  const historyTag = reader.uint(6);
  const modeTag = reader.uint(1);
  const nativeFilesystemTag = reader.uint(1);
  // Tags below 6 name retired history schemas: such a history refuses at open.
  const history = [
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    SCHEMA_HISTORY,
  ] as const;
  const mode = ["offline", "serving"] as const;
  if (
    history[historyTag] === undefined ||
    mode[modeTag] === undefined ||
    (nativeFilesystemTag !== 0 && nativeFilesystemTag !== 1)
  ) {
    throw new TypeError("unsupported accepted history schema selection");
  }
  const value = Object.freeze({
    revision: 6,
    history: history[historyTag],
    mode: mode[modeTag],
    nativeFilesystem: nativeFilesystemTag === 1,
  } as const);
  reader.done();
  if (!exactEqual(encodeAcceptedHistorySchema(value), bytes)) {
    throw new TypeError("accepted history schema bytes are noncanonical");
  }
  return value;
};

const canonicalTextDecoder = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
});
const MAX_CANONICAL_FIELD_BYTES = 4 * 1024 * 1024;
const MAX_CANONICAL_RECORD_BYTES = 16 * 1024 * 1024;
const joinCanonicalBytes = (parts: readonly Uint8Array[]): Uint8Array => {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
};

class CanonicalWriter {
  private readonly parts: Uint8Array[] = [];

  uint(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new TypeError("canonical integer is invalid");
    this.parts.push(uvarint(value));
  }

  text(value: string): void {
    if (typeof value !== "string") throw new TypeError("canonical text must be a string");
    const bytes = textEncoder.encode(value);
    if (
      bytes.byteLength > MAX_CANONICAL_FIELD_BYTES ||
      canonicalTextDecoder.decode(bytes) !== value
    ) {
      throw new TypeError("canonical text is not bounded strict UTF-8");
    }
    this.uint(bytes.byteLength);
    this.parts.push(bytes);
  }

  bytes(value: Uint8Array): void {
    if (!(value instanceof Uint8Array) || value.byteLength > MAX_CANONICAL_FIELD_BYTES) {
      throw new TypeError("canonical bytes are invalid or too large");
    }
    this.uint(value.byteLength);
    this.parts.push(new Uint8Array(value));
  }

  tag(present: boolean): void {
    this.parts.push(Uint8Array.of(present ? 1 : 0));
  }

  finish(max = MAX_CANONICAL_RECORD_BYTES): Uint8Array {
    const value = joinCanonicalBytes(this.parts);
    if (value.byteLength > max) throw new RangeError("canonical record exceeds limit");
    return value;
  }
}

class CanonicalReader {
  private offset = 0;
  constructor(private readonly canonical: Uint8Array) {
    if (!(canonical instanceof Uint8Array) || canonical.byteLength > MAX_CANONICAL_RECORD_BYTES) {
      throw new RangeError("canonical record exceeds limit");
    }
  }

  uint(): number {
    const start = this.offset;
    let value = 0;
    let multiplier = 1;
    for (let count = 0; count < 10; count += 1) {
      const byte = this.take(1)[0]!;
      const low = byte & 0x7f;
      if (
        multiplier > Number.MAX_SAFE_INTEGER ||
        low * multiplier > Number.MAX_SAFE_INTEGER - value
      ) {
        throw new TypeError("canonical integer overflows");
      }
      value += low * multiplier;
      if ((byte & 0x80) === 0) {
        if (uvarint(value).byteLength !== this.offset - start) {
          throw new TypeError("canonical integer is not minimally encoded");
        }
        return value;
      }
      multiplier *= 128;
    }
    throw new TypeError("canonical integer is too long");
  }

  text(): string {
    const length = this.uint();
    if (length > MAX_CANONICAL_FIELD_BYTES) throw new RangeError("canonical text exceeds limit");
    const bytes = this.take(length);
    // A fatal decode that keeps a BOM (`ignoreBOM`) re-encodes to exactly its input.
    return canonicalTextDecoder.decode(bytes);
  }

  bytes(): Uint8Array {
    const length = this.uint();
    if (length > MAX_CANONICAL_FIELD_BYTES) throw new RangeError("canonical bytes exceed limit");
    return new Uint8Array(this.take(length));
  }

  tag(): boolean {
    const value = this.take(1)[0];
    if (value !== 0 && value !== 1) throw new TypeError("canonical optional tag is invalid");
    return value === 1;
  }

  done(): void {
    if (this.offset !== this.canonical.byteLength)
      throw new TypeError("canonical value has trailing bytes");
  }

  private take(length: number): Uint8Array {
    if (this.offset + length > this.canonical.byteLength)
      throw new TypeError("canonical value is truncated");
    const value = this.canonical.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }
}

const sameCanonicalBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);

/**
 * The sole accepting WAL row. It names the stored objects that hold its record, transition,
 * assessment and delivery intent root instead of embedding them; the decoded value carries them
 * resolved. The record object's roots name the retention tree.
 */
export interface FinalAcceptedHistoryWalEntryV3 {
  readonly kind: "final-accept";
  readonly revision: 3;
  readonly entryId: `scw3_b3:${string}`;
  readonly recordObjectId: `aho1_b3:${string}`;
  readonly transitionObjectId: `aho1_b3:${string}`;
  readonly assessmentObjectId: `aho1_b3:${string}`;
  readonly deliveryIntentObjectId?: `aho1_b3:${string}`;
  readonly acceptedRevision: AcceptedProjectRevisionV3;
  readonly transition: SourceCompleteAcceptedTransitionV3;
  readonly assessment: AdmissionAssessmentV2;
  /** The intent's stored root; its id-list chunks are retained history objects. */
  readonly deliveryIntent?: ProjectDeliveryIntentRootV4;
}

type FinalAcceptedHistoryWalEntryInputV3 = Omit<FinalAcceptedHistoryWalEntryV3, "entryId">;

/** Reads a history object an entry names; it throws when the object is absent. */
export type AcceptedHistoryWalObjectReaderV1 = (objectId: string) => AcceptedHistoryObjectV1;

const WAL_ENTRY_DOMAIN = "source-complete-incremental-authored-sites-wal-entry-v8";

function encodeFinalAcceptedHistoryWalPreimage(
  value: FinalAcceptedHistoryWalEntryInputV3,
): Uint8Array {
  const writer = new CanonicalWriter();
  writer.text(WAL_ENTRY_DOMAIN);
  writer.uint(3);
  writer.text(value.recordObjectId);
  writer.text(value.transitionObjectId);
  writer.text(value.assessmentObjectId);
  writer.tag(value.deliveryIntentObjectId !== undefined);
  if (value.deliveryIntentObjectId !== undefined) writer.text(value.deliveryIntentObjectId);
  return writer.finish(4 * 1024 * 1024);
}

function encodeFinalAcceptedHistoryWalEnvelope(
  entryId: FinalAcceptedHistoryWalEntryV3["entryId"],
  preimage: Uint8Array,
): Uint8Array {
  const writer = new CanonicalWriter();
  writer.text(entryId);
  writer.bytes(preimage);
  return writer.finish(4 * 1024 * 1024);
}

/**
 * @internal Binds the values to each other and hashes the object ids that name them. Only two
 * callers create entries, and each makes the named objects hold their values by construction:
 * history addresses the objects from the encodings of these values, and the decoder reads the
 * values from the named objects. No encoder accepts an entry another caller built.
 */
export function createFinalAcceptedHistoryWalEntryV3(
  input: FinalAcceptedHistoryWalEntryInputV3,
): FinalAcceptedHistoryWalEntryV3 {
  if (input.kind !== "final-accept" || input.revision !== 3) {
    throw new TypeError("final WAL entry kind or revision is invalid");
  }
  for (const id of [
    input.recordObjectId,
    input.transitionObjectId,
    input.assessmentObjectId,
    ...(input.deliveryIntentObjectId === undefined ? [] : [input.deliveryIntentObjectId]),
  ])
    if (!isCanonicalId("aho1_b3:", id)) throw new TypeError("final WAL object id is invalid");
  const assessment = admitCanonicalAdmissionAssessmentV2(input.assessment);
  if (assessment.outcome === "refuse") throw new TypeError("refused assessment cannot be accepted");
  const acceptedRevision = validateAcceptedProjectRevisionV3(input.acceptedRevision, assessment);
  const { transition, deliveryIntent } = input;
  if (
    transition.kind === "successor"
      ? transition.correspondenceId !== acceptedRevision.authoredSites.correspondenceId
      : acceptedRevision.authoredSites.correspondenceId !== undefined
  )
    throw new TypeError("final WAL transition and authored-site roots disagree");
  if (
    transition.to.acceptedRevisionId !== acceptedRevision.acceptedRevisionId ||
    transition.to.sourceManifestId !== acceptedRevision.sourceManifestId ||
    transition.to.projectAssetManifestId !== acceptedRevision.projectAssetManifestId ||
    transition.to.normalizedProjectRevisionId !== acceptedRevision.normalizedProjectRevisionId ||
    transition.to.head.sessionId !== acceptedRevision.head.sessionId ||
    transition.to.head.walEpoch !== acceptedRevision.head.walEpoch ||
    transition.to.head.seq !== acceptedRevision.head.seq ||
    transition.to.head.projectId !== acceptedRevision.head.projectId
  ) {
    throw new TypeError("final WAL transition does not bind the accepted record");
  }
  if (
    deliveryIntent?.intentId !== acceptedRevision.deliveryIntentId ||
    (deliveryIntent === undefined) !== (input.deliveryIntentObjectId === undefined)
  ) {
    throw new TypeError("final WAL delivery arm does not bind the accepted record");
  }
  const draft = Object.freeze({
    kind: "final-accept" as const,
    revision: 3 as const,
    recordObjectId: input.recordObjectId,
    transitionObjectId: input.transitionObjectId,
    assessmentObjectId: input.assessmentObjectId,
    ...(input.deliveryIntentObjectId === undefined
      ? {}
      : { deliveryIntentObjectId: input.deliveryIntentObjectId }),
    acceptedRevision,
    transition,
    assessment,
    ...(deliveryIntent === undefined ? {} : { deliveryIntent }),
  });
  const preimage = encodeFinalAcceptedHistoryWalPreimage(draft);
  const canonical = Object.freeze({
    ...draft,
    entryId: hashCanonicalId("scw3_b3:", preimage) as `scw3_b3:${string}`,
  });
  OWNED_FINAL_WAL_BYTES_V3.set(
    canonical,
    encodeFinalAcceptedHistoryWalEnvelope(canonical.entryId, preimage),
  );
  return canonical;
}

/**
 * @internal The bytes `createFinalAcceptedHistoryWalEntryV3` encoded and hashed for `value`, without
 * a copy; `undefined` for a value it did not create. The caller must neither change nor expose them.
 */
export function retainedFinalAcceptedHistoryWalEntryBytes(
  value: FinalAcceptedHistoryWalEntryV3,
): Uint8Array | undefined {
  return OWNED_FINAL_WAL_BYTES_V3.get(value);
}

export function encodeFinalAcceptedHistoryWalEntryV3(
  value: FinalAcceptedHistoryWalEntryV3,
): Uint8Array {
  const retained =
    typeof value === "object" && value !== null ? OWNED_FINAL_WAL_BYTES_V3.get(value) : undefined;
  if (retained === undefined) throw new TypeError("final WAL entry was not created or decoded");
  return new Uint8Array(retained);
}

/** Decodes entry bytes, reading the record, transition, assessment and intent root it names. */
export function decodeFinalAcceptedHistoryWalEntryV3(
  bytes: Uint8Array,
  read: AcceptedHistoryWalObjectReaderV1,
): FinalAcceptedHistoryWalEntryV3 {
  const outer = new CanonicalReader(bytes);
  const entryId = outer.text();
  const preimage = outer.bytes();
  outer.done();
  const reader = new CanonicalReader(preimage);
  if (reader.text() !== WAL_ENTRY_DOMAIN || reader.uint() !== 3) {
    throw new TypeError("wrong final WAL entry domain");
  }
  const objectId = () => reader.text() as `aho1_b3:${string}`;
  const recordObjectId = objectId();
  const transitionObjectId = objectId();
  const assessmentObjectId = objectId();
  const deliveryIntentObjectId = reader.tag() ? objectId() : undefined;
  reader.done();
  const payload = (id: string, kind: AcceptedHistoryObjectV1["kind"]): Uint8Array => {
    const object = read(id);
    if (object.kind !== kind) throw new TypeError(`final WAL ${kind} object has another kind`);
    return retainedAcceptedHistoryObjectPayload(object) ?? object.bytes;
  };
  const canonical = createFinalAcceptedHistoryWalEntryV3({
    kind: "final-accept",
    revision: 3,
    recordObjectId,
    transitionObjectId,
    assessmentObjectId,
    ...(deliveryIntentObjectId === undefined ? {} : { deliveryIntentObjectId }),
    acceptedRevision: decodeAcceptedProjectRevisionV3(payload(recordObjectId, "accepted-record")),
    transition: decodeSourceCompleteAcceptedTransitionV3(
      payload(transitionObjectId, "accepted-transition"),
    ),
    assessment: decodeAdmissionAssessmentV2(payload(assessmentObjectId, "assessment")),
    ...(deliveryIntentObjectId === undefined
      ? {}
      : {
          deliveryIntent: decodeProjectDeliveryIntentRootV4(
            payload(deliveryIntentObjectId, "delivery-intent"),
          ),
        }),
  });
  if (
    canonical.entryId !== entryId ||
    !sameCanonicalBytes(encodeFinalAcceptedHistoryWalEntryV3(canonical), bytes)
  ) {
    throw new TypeError("final WAL entry id or bytes do not reproduce");
  }
  return canonical;
}

/** Storage-independent point descriptor used by CI, export, and eject. */
export interface AcceptedProjectCheckpointDescriptorV2 {
  readonly revision: 2;
  readonly checkpointId: `apci1_b3:${string}`;
  readonly sessionId: string;
  readonly walEpoch: string;
  readonly acceptedSchema: "source-complete-incremental-basis+authored-sites/6";
  readonly accepted: Readonly<{
    readonly acceptedRevisionId: `apr2_b3:${string}`;
    readonly acceptedRecordId: `aprr3_b3:${string}`;
  }> | null;
  readonly head: Readonly<{
    readonly sessionId: string;
    readonly walEpoch: string;
    readonly seq: number;
    readonly projectId: `npr2_b3:${string}`;
  }> | null;
  readonly entryId: `scw3_b3:${string}` | null;
}

type AcceptedProjectCheckpointDescriptorInputV2 = Omit<
  AcceptedProjectCheckpointDescriptorV2,
  "checkpointId"
>;

const CHECKPOINT_DOMAIN = "accepted-project-checkpoint-v3";

const canonicalCheckpointDescriptorInput = (
  input: AcceptedProjectCheckpointDescriptorInputV2,
): AcceptedProjectCheckpointDescriptorInputV2 => {
  if (
    input.revision !== 2 ||
    input.sessionId.length === 0 ||
    input.walEpoch.length === 0 ||
    input.acceptedSchema !== "source-complete-incremental-basis+authored-sites/6"
  ) {
    throw new TypeError("accepted project checkpoint identity is invalid");
  }
  const absent = input.accepted === null;
  if (absent !== (input.head === null) || absent !== (input.entryId === null)) {
    throw new TypeError("checkpoint accepted fields must be present as one arm");
  }
  if (!absent) {
    const accepted = input.accepted!;
    const head = input.head!;
    if (
      !isCanonicalId("apr2_b3:", accepted.acceptedRevisionId) ||
      !isCanonicalId("aprr3_b3:", accepted.acceptedRecordId) ||
      !isCanonicalId("scw3_b3:", input.entryId!) ||
      !isCanonicalId("npr2_b3:", head.projectId) ||
      head.sessionId !== input.sessionId ||
      head.walEpoch !== input.walEpoch ||
      !Number.isSafeInteger(head.seq) ||
      head.seq < 0
    ) {
      throw new TypeError("checkpoint accepted arm is invalid");
    }
  }
  return Object.freeze({
    revision: 2,
    sessionId: input.sessionId,
    walEpoch: input.walEpoch,
    acceptedSchema: input.acceptedSchema,
    accepted: input.accepted === null ? null : Object.freeze({ ...input.accepted }),
    head: input.head === null ? null : Object.freeze({ ...input.head }),
    entryId: input.entryId,
  });
};

const encodeAcceptedProjectCheckpointPreimageV2 = (
  input: AcceptedProjectCheckpointDescriptorInputV2,
): Uint8Array => {
  const value = canonicalCheckpointDescriptorInput(input);
  const writer = new CanonicalWriter();
  writer.text(CHECKPOINT_DOMAIN);
  writer.uint(2);
  writer.text(value.sessionId);
  writer.text(value.walEpoch);
  writer.text(value.acceptedSchema);
  writer.uint(value.accepted === null ? 0 : 1);
  if (value.accepted !== null) {
    writer.text(value.accepted.acceptedRevisionId);
    writer.text(value.accepted.acceptedRecordId);
    writer.text(value.head!.sessionId);
    writer.text(value.head!.walEpoch);
    writer.uint(value.head!.seq);
    writer.text(value.head!.projectId);
    writer.text(value.entryId!);
  }
  return writer.finish(EXACT_CODEC_LIMIT);
};

export function createAcceptedProjectCheckpointDescriptorV2(
  input: AcceptedProjectCheckpointDescriptorInputV2,
): AcceptedProjectCheckpointDescriptorV2 {
  const canonical = canonicalCheckpointDescriptorInput(input);
  return Object.freeze({
    ...canonical,
    checkpointId: hashCanonicalId(
      "apci1_b3:",
      encodeAcceptedProjectCheckpointPreimageV2(canonical),
    ) as `apci1_b3:${string}`,
  });
}

export function encodeAcceptedProjectCheckpointDescriptorV2(
  value: AcceptedProjectCheckpointDescriptorV2,
): Uint8Array {
  const canonical = createAcceptedProjectCheckpointDescriptorV2(value);
  if (canonical.checkpointId !== value.checkpointId) {
    throw new TypeError("checkpoint identity does not reproduce");
  }
  return encodeAcceptedProjectCheckpointPreimageV2(canonical);
}

export function decodeAcceptedProjectCheckpointDescriptorV2(
  bytes: Uint8Array,
): AcceptedProjectCheckpointDescriptorV2 {
  const reader = new CanonicalReader(bytes);
  if (reader.text() !== CHECKPOINT_DOMAIN || reader.uint() !== 2) {
    throw new TypeError("wrong accepted project checkpoint domain");
  }
  const sessionId = reader.text();
  const walEpoch = reader.text();
  const acceptedSchema = reader.text();
  const acceptedTag = reader.uint();
  if (acceptedTag !== 0 && acceptedTag !== 1) {
    throw new TypeError("checkpoint accepted arm is invalid");
  }
  const accepted =
    acceptedTag === 0
      ? null
      : {
          acceptedRevisionId: reader.text() as `apr2_b3:${string}`,
          acceptedRecordId: reader.text() as `aprr3_b3:${string}`,
        };
  const head =
    acceptedTag === 0
      ? null
      : {
          sessionId: reader.text(),
          walEpoch: reader.text(),
          seq: reader.uint(),
          projectId: reader.text() as `npr2_b3:${string}`,
        };
  const entryId = acceptedTag === 0 ? null : (reader.text() as `scw3_b3:${string}`);
  reader.done();
  const value = createAcceptedProjectCheckpointDescriptorV2({
    revision: 2,
    sessionId,
    walEpoch,
    acceptedSchema: acceptedSchema as AcceptedProjectCheckpointDescriptorV2["acceptedSchema"],
    accepted,
    head,
    entryId,
  });
  if (!sameCanonicalBytes(encodeAcceptedProjectCheckpointDescriptorV2(value), bytes)) {
    throw new TypeError("checkpoint bytes are noncanonical");
  }
  return value;
}
