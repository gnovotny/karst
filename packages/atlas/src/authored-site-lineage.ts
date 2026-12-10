import { hashCanonicalId, isCanonicalId, uvarint } from "@karst/crypto";

import {
  lookupProjectSource,
  readProjectSourceBytes,
  verifyProjectSourceClosure,
  type ProjectSourceTreeV1,
} from "./accepted-project-source";
import type { FinalProjectHeadRefV2 } from "./final-project-transition-codecs";
import {
  decodeAuthoredSiteAddress,
  encodeAuthoredSiteAddress,
  encodeAuthoredSiteRef,
  resolveAuthoredSiteAddress,
  validateAuthoredSiteAddress,
  validateAuthoredSiteRoster,
  type AuthoredSiteAddress,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
} from "./authored-site-roster";
import {
  canonicalArray,
  canonicalByteKey,
  canonicalRecord,
  canonicalText,
  canonicalUint,
  compareCanonicalBytes,
  concatCanonicalBytes,
  ownCanonicalBytes as ownCanonicalCarrierBytes,
  preflightCanonicalWork as preflightCanonicalCarrierWork,
  sameCanonicalBytes,
  snapshotCanonicalDataGraph,
  type CanonicalCarrierPolicy,
} from "./authored-site-canonical-carriers";
import {
  encodeAuthoredDeclarationRef,
  type AuthoredDeclarationRef,
} from "./project-correspondence";

export const AUTHORED_SITE_LINEAGE_WITNESS_DOMAIN = "authored-site-lineage-witness-v1";
export const AUTHORED_SITE_LINEAGE_WITNESS_REVISION = 1 as const;
export const AUTHORED_SITE_SPAN_DOMAIN = "authored-site-span-v1";

export type AuthoredSiteLineageWitnessId = `aslw1_b3:${string}`;
export type AuthoredSiteSpanFingerprint = `b3:${string}`;

export interface AuthoredSourceRangeV1 {
  readonly modulePath: string;
  readonly start: number;
  readonly end: number;
}

export interface AuthoredSourceOriginSegmentV1 {
  readonly previous: AuthoredSourceRangeV1;
  readonly next: AuthoredSourceRangeV1;
}

export interface AuthoredSiteLineageWitnessPayloadV1 {
  readonly revision: 1;
  readonly fromHead: FinalProjectHeadRefV2;
  readonly toHead: FinalProjectHeadRefV2;
  readonly previousSourceManifestId: `sm1_b3:${string}`;
  readonly nextSourceManifestId: `sm1_b3:${string}`;
  readonly previous: AuthoredSiteAddress;
  readonly next: AuthoredSiteAddress;
  readonly previousSpanFingerprint: AuthoredSiteSpanFingerprint;
  readonly nextSpanFingerprint: AuthoredSiteSpanFingerprint;
  readonly originMap: readonly [AuthoredSourceOriginSegmentV1, ...AuthoredSourceOriginSegmentV1[]];
}

export interface AuthoredSiteLineageWitnessV1 extends AuthoredSiteLineageWitnessPayloadV1 {
  readonly witnessId: AuthoredSiteLineageWitnessId;
}

export interface AuthoredDeclarationIdentityPairV1 {
  readonly previous: AuthoredDeclarationRef;
  readonly next: AuthoredDeclarationRef;
}

/**
 * Exact retained values used by admission and recovery. `authenticatedOriginMap`
 * is supplied by the already-authenticated change; the verifier never derives it
 * from equal bytes.
 */
export interface AuthoredSiteLineageVerificationBasisV1 {
  readonly previousSource: ProjectSourceTreeV1;
  readonly nextSource: ProjectSourceTreeV1;
  readonly previousRoster: AuthoredSiteRoster;
  readonly nextRoster: AuthoredSiteRoster;
  readonly authenticatedOriginMap: readonly [
    AuthoredSourceOriginSegmentV1,
    ...AuthoredSourceOriginSegmentV1[],
  ];
  readonly declarationPairs: readonly AuthoredDeclarationIdentityPairV1[];
}

export type AuthoredSiteLineageErrorReason =
  | "malformed-witness"
  | "witness-id-mismatch"
  | "basis-mismatch"
  | "invalid-origin-map"
  | "source-mismatch"
  | "endpoint-mismatch"
  | "span-fingerprint-mismatch";

export class AuthoredSiteLineageError extends Error {
  constructor(
    readonly reason: AuthoredSiteLineageErrorReason,
    message: string,
  ) {
    super(`authored site lineage: ${message}`);
    this.name = "AuthoredSiteLineageError";
  }
}

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const MAX_CANONICAL_BYTES = 4 * 1024 * 1024;
const MAX_ARRAY_ITEMS = 65_536;
function fail(reason: AuthoredSiteLineageErrorReason, message: string): never {
  throw new AuthoredSiteLineageError(reason, message);
}

const CARRIER_POLICY: CanonicalCarrierPolicy = {
  maxBytes: MAX_CANONICAL_BYTES,
  maxItems: MAX_ARRAY_ITEMS,
  fail: (message) => fail("malformed-witness", message),
  isFailure: (error) => error instanceof AuthoredSiteLineageError,
};
const BASIS_POLICY: CanonicalCarrierPolicy = {
  maxBytes: 24 * 1024 * 1024,
  maxItems: MAX_ARRAY_ITEMS,
  fail: (message) => fail("basis-mismatch", message),
  isFailure: (error) => error instanceof AuthoredSiteLineageError,
};
function preflightCanonicalWork(value: unknown, at: string): void {
  preflightCanonicalCarrierWork(value, at, CARRIER_POLICY);
}
function snapshotDataGraph<T>(value: T, at: string): T {
  return snapshotCanonicalDataGraph(value, at, BASIS_POLICY);
}
function concat(parts: readonly Uint8Array[]): Uint8Array {
  return concatCanonicalBytes(parts, CARRIER_POLICY);
}

const byteCompare = compareCanonicalBytes;
const sameBytes = sameCanonicalBytes;
const byteKey = canonicalByteKey;
function ownCanonicalBytes(value: unknown, at: string): Uint8Array {
  return ownCanonicalCarrierBytes(value, at, CARRIER_POLICY);
}
function text(value: unknown, at: string, allowEmpty = false): string {
  return canonicalText(value, at, allowEmpty, CARRIER_POLICY);
}
function canonicalModulePath(value: unknown, at: string): string {
  const path = text(value, at);
  if (
    path.startsWith("/") ||
    path.endsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    /^[A-Za-z]:/u.test(path) ||
    path.includes("://") ||
    path.split("/").some((part) => part.length === 0 || part === "." || part === "..")
  )
    return fail("malformed-witness", `${at} is not a canonical project-relative path`);
  return path;
}

function uint(value: unknown, at: string): number {
  return canonicalUint(value, at, CARRIER_POLICY);
}

type DataRecord = Record<string, unknown>;

function record(value: unknown, keys: readonly string[], at: string): DataRecord {
  return canonicalRecord(value, keys, at, CARRIER_POLICY);
}

function array<T>(value: unknown, at: string, map: (item: unknown, at: string) => T): readonly T[] {
  return canonicalArray(value, at, map, CARRIER_POLICY);
}
function lpText(value: string): Uint8Array {
  const bytes = ENCODER.encode(text(value, "canonical text", true));
  return concat([uvarint(bytes.byteLength), bytes]);
}

function lpBytes(value: Uint8Array): Uint8Array {
  return concat([uvarint(value.byteLength), value]);
}

function snapshotHead(value: unknown, at: string): FinalProjectHeadRefV2 {
  const row = record(value, ["sessionId", "walEpoch", "seq", "projectId"], at);
  if (!isCanonicalId("npr2_b3:", row.projectId)) {
    return fail("malformed-witness", `${at}.projectId is not canonical`);
  }
  return Object.freeze({
    sessionId: text(row.sessionId, `${at}.sessionId`),
    walEpoch: text(row.walEpoch, `${at}.walEpoch`),
    seq: uint(row.seq, `${at}.seq`),
    projectId: row.projectId,
  });
}

function encodeHead(value: FinalProjectHeadRefV2): Uint8Array {
  const head = snapshotHead(value, "head");
  return concat([
    lpText(head.sessionId),
    lpText(head.walEpoch),
    uvarint(head.seq),
    lpText(head.projectId),
  ]);
}

function snapshotRange(value: unknown, at: string, nonempty: boolean): AuthoredSourceRangeV1 {
  const row = record(value, ["modulePath", "start", "end"], at);
  const start = uint(row.start, `${at}.start`);
  const end = uint(row.end, `${at}.end`);
  if (end < start || (nonempty && end === start)) {
    return fail(
      "invalid-origin-map",
      `${at} must be ${nonempty ? "a non-empty" : "an ordered"} range`,
    );
  }
  return Object.freeze({
    modulePath: canonicalModulePath(row.modulePath, `${at}.modulePath`),
    start,
    end,
  });
}

export function encodeAuthoredSourceRangeV1(value: AuthoredSourceRangeV1): Uint8Array {
  const range = snapshotRange(value, "source range", false);
  return concat([lpText(range.modulePath), uvarint(range.start), uvarint(range.end)]);
}

export function compareAuthoredSourceRangesV1(
  left: AuthoredSourceRangeV1,
  right: AuthoredSourceRangeV1,
): number {
  return byteCompare(encodeAuthoredSourceRangeV1(left), encodeAuthoredSourceRangeV1(right));
}

function compareRangeLocations(left: AuthoredSourceRangeV1, right: AuthoredSourceRangeV1): number {
  if (left.modulePath !== right.modulePath) return left.modulePath < right.modulePath ? -1 : 1;
  return left.start - right.start || left.end - right.end;
}

function snapshotOrigin(value: unknown, at: string): AuthoredSourceOriginSegmentV1 {
  const row = record(value, ["previous", "next"], at);
  return Object.freeze({
    previous: snapshotRange(row.previous, `${at}.previous`, true),
    next: snapshotRange(row.next, `${at}.next`, true),
  });
}

export function encodeAuthoredSourceOriginSegmentV1(
  value: AuthoredSourceOriginSegmentV1,
): Uint8Array {
  const segment = snapshotOrigin(value, "origin segment");
  return concat([
    lpBytes(encodeAuthoredSourceRangeV1(segment.previous)),
    lpBytes(encodeAuthoredSourceRangeV1(segment.next)),
  ]);
}

function compareOrigins(
  left: AuthoredSourceOriginSegmentV1,
  right: AuthoredSourceOriginSegmentV1,
): number {
  const previous = compareAuthoredSourceRangesV1(left.previous, right.previous);
  return previous === 0 ? compareAuthoredSourceRangesV1(left.next, right.next) : previous;
}

function canonicalOriginMap(
  value: unknown,
  at: string,
): readonly [AuthoredSourceOriginSegmentV1, ...AuthoredSourceOriginSegmentV1[]] {
  let aggregate = 0;
  const sorted = [...array(value, at, snapshotOrigin)]
    .map((segment) => {
      aggregate += encodeAuthoredSourceOriginSegmentV1(segment).byteLength;
      if (aggregate > MAX_CANONICAL_BYTES) {
        fail("malformed-witness", `${at} exceeds the canonical byte bound`);
      }
      return segment;
    })
    .sort(compareOrigins);
  if (sorted.length === 0) fail("invalid-origin-map", `${at} must not be empty`);
  assertRangesNonoverlap(
    sorted.map((segment) => segment.previous),
    `${at} overlaps on the previous side`,
  );
  assertRangesNonoverlap(
    sorted.map((segment) => segment.next),
    `${at} overlaps on the next side`,
  );
  return Object.freeze(sorted) as unknown as readonly [
    AuthoredSourceOriginSegmentV1,
    ...AuthoredSourceOriginSegmentV1[],
  ];
}

function assertRangesNonoverlap(ranges: readonly AuthoredSourceRangeV1[], message: string): void {
  const sorted = [...ranges].sort(compareRangeLocations);
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1]!;
    const current = sorted[index]!;
    if (previous.modulePath === current.modulePath && current.start < previous.end) {
      fail("invalid-origin-map", message);
    }
  }
}

function encodeOriginMap(value: readonly AuthoredSourceOriginSegmentV1[]): Uint8Array {
  const map = canonicalOriginMap(value, "origin map");
  return concat([
    uvarint(map.length),
    ...map.map((segment) => lpBytes(encodeAuthoredSourceOriginSegmentV1(segment))),
  ]);
}

function id<P extends string>(prefix: P, value: unknown, at: string): `${P}${string}` {
  if (!isCanonicalId(prefix, value))
    return fail("malformed-witness", `${at} is not a canonical ${prefix} id`);
  return value as `${P}${string}`;
}

function payload(value: unknown): AuthoredSiteLineageWitnessPayloadV1 {
  const row = record(
    value,
    [
      "revision",
      "fromHead",
      "toHead",
      "previousSourceManifestId",
      "nextSourceManifestId",
      "previous",
      "next",
      "previousSpanFingerprint",
      "nextSpanFingerprint",
      "originMap",
    ],
    "lineage witness payload",
  );
  if (row.revision !== 1) fail("malformed-witness", "revision must be 1");
  const fromHead = snapshotHead(row.fromHead, "fromHead");
  const toHead = snapshotHead(row.toHead, "toHead");
  if (
    fromHead.sessionId !== toHead.sessionId ||
    fromHead.walEpoch !== toHead.walEpoch ||
    toHead.seq !== fromHead.seq + 1
  )
    fail("endpoint-mismatch", "heads are not one exact accepted successor");
  return Object.freeze({
    revision: 1,
    fromHead,
    toHead,
    previousSourceManifestId: id(
      "sm1_b3:",
      row.previousSourceManifestId,
      "previousSourceManifestId",
    ),
    nextSourceManifestId: id("sm1_b3:", row.nextSourceManifestId, "nextSourceManifestId"),
    previous: validateAuthoredSiteAddress(row.previous),
    next: validateAuthoredSiteAddress(row.next),
    previousSpanFingerprint: id("b3:", row.previousSpanFingerprint, "previousSpanFingerprint"),
    nextSpanFingerprint: id("b3:", row.nextSpanFingerprint, "nextSpanFingerprint"),
    originMap: canonicalOriginMap(row.originMap, "originMap"),
  });
}

function encodePayload(value: AuthoredSiteLineageWitnessPayloadV1): Uint8Array {
  const { witnessId: _witnessId, ...payloadValue } = value as AuthoredSiteLineageWitnessV1;
  const witness = payload(payloadValue);
  return concat([
    lpText(AUTHORED_SITE_LINEAGE_WITNESS_DOMAIN),
    uvarint(1),
    lpBytes(encodeHead(witness.fromHead)),
    lpBytes(encodeHead(witness.toHead)),
    lpText(witness.previousSourceManifestId),
    lpText(witness.nextSourceManifestId),
    lpBytes(encodeAuthoredSiteAddress(witness.previous)),
    lpBytes(encodeAuthoredSiteAddress(witness.next)),
    lpText(witness.previousSpanFingerprint),
    lpText(witness.nextSpanFingerprint),
    encodeOriginMap(witness.originMap),
  ]);
}

export function authoredSiteLineageWitness(
  value: AuthoredSiteLineageWitnessPayloadV1,
): AuthoredSiteLineageWitnessV1 {
  preflightCanonicalWork(value, "lineage witness payload");
  const canonical = payload(value);
  const witnessId = hashCanonicalId(
    "aslw1_b3:",
    encodePayload(canonical),
  ) as AuthoredSiteLineageWitnessId;
  return Object.freeze({ ...canonical, witnessId });
}

export function validateAuthoredSiteLineageWitness(value: unknown): AuthoredSiteLineageWitnessV1 {
  const row = record(
    value,
    [
      "revision",
      "witnessId",
      "fromHead",
      "toHead",
      "previousSourceManifestId",
      "nextSourceManifestId",
      "previous",
      "next",
      "previousSpanFingerprint",
      "nextSpanFingerprint",
      "originMap",
    ],
    "lineage witness",
  );
  const canonical = authoredSiteLineageWitness({
    revision: row.revision as 1,
    fromHead: row.fromHead as FinalProjectHeadRefV2,
    toHead: row.toHead as FinalProjectHeadRefV2,
    previousSourceManifestId: row.previousSourceManifestId as `sm1_b3:${string}`,
    nextSourceManifestId: row.nextSourceManifestId as `sm1_b3:${string}`,
    previous: row.previous as AuthoredSiteAddress,
    next: row.next as AuthoredSiteAddress,
    previousSpanFingerprint: row.previousSpanFingerprint as AuthoredSiteSpanFingerprint,
    nextSpanFingerprint: row.nextSpanFingerprint as AuthoredSiteSpanFingerprint,
    originMap: row.originMap as [AuthoredSourceOriginSegmentV1, ...AuthoredSourceOriginSegmentV1[]],
  });
  if (!isCanonicalId("aslw1_b3:", row.witnessId) || canonical.witnessId !== row.witnessId) {
    fail("witness-id-mismatch", "witness digest does not match its payload");
  }
  return canonical;
}

class Reader {
  #offset = 0;
  constructor(readonly bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_CANONICAL_BYTES) {
      fail("malformed-witness", "canonical carrier must be at most 4 MiB");
    }
  }
  uint(at: string): number {
    const start = this.#offset;
    let value = 0;
    let scale = 1;
    for (let count = 0; count < 8; count += 1) {
      const byte = this.bytes[this.#offset++];
      if (byte === undefined) return fail("malformed-witness", `${at} is truncated`);
      value += (byte & 0x7f) * scale;
      if (!Number.isSafeInteger(value))
        return fail("malformed-witness", `${at} exceeds safe integer range`);
      if ((byte & 0x80) === 0) {
        if (!sameBytes(this.bytes.subarray(start, this.#offset), uvarint(value))) {
          return fail("malformed-witness", `${at} is non-minimal`);
        }
        return value;
      }
      scale *= 128;
    }
    return fail("malformed-witness", `${at} is overlong`);
  }
  bytesValue(at: string): Uint8Array {
    const length = this.uint(`${at}.length`);
    const end = this.#offset + length;
    if (end > this.bytes.byteLength) return fail("malformed-witness", `${at} is truncated`);
    const result = this.bytes.slice(this.#offset, end);
    this.#offset = end;
    return result;
  }
  text(at: string): string {
    try {
      return text(DECODER.decode(this.bytesValue(at)), at, true);
    } catch (error) {
      if (error instanceof AuthoredSiteLineageError) throw error;
      return fail("malformed-witness", `${at} is invalid UTF-8`);
    }
  }
  done(at: string): void {
    if (this.#offset !== this.bytes.byteLength)
      fail("malformed-witness", `${at} has trailing bytes`);
  }
  remaining(): number {
    return this.bytes.byteLength - this.#offset;
  }
}

function decodeHead(bytes: Uint8Array): FinalProjectHeadRefV2 {
  const reader = new Reader(bytes);
  const result = snapshotHead(
    {
      sessionId: reader.text("head.sessionId"),
      walEpoch: reader.text("head.walEpoch"),
      seq: reader.uint("head.seq"),
      projectId: reader.text("head.projectId"),
    },
    "head",
  );
  reader.done("head");
  return result;
}

export function decodeAuthoredSourceRangeV1(bytes: Uint8Array): AuthoredSourceRangeV1 {
  const owned = ownCanonicalBytes(bytes, "encoded source range");
  const reader = new Reader(owned);
  const range = snapshotRange(
    {
      modulePath: reader.text("range.modulePath"),
      start: reader.uint("range.start"),
      end: reader.uint("range.end"),
    },
    "range",
    false,
  );
  reader.done("range");
  if (!sameBytes(encodeAuthoredSourceRangeV1(range), owned))
    fail("malformed-witness", "range is noncanonical");
  return range;
}

export function decodeAuthoredSourceOriginSegmentV1(
  bytes: Uint8Array,
): AuthoredSourceOriginSegmentV1 {
  const owned = ownCanonicalBytes(bytes, "encoded origin segment");
  const reader = new Reader(owned);
  const segment = snapshotOrigin(
    {
      previous: decodeAuthoredSourceRangeV1(reader.bytesValue("origin.previous")),
      next: decodeAuthoredSourceRangeV1(reader.bytesValue("origin.next")),
    },
    "origin",
  );
  reader.done("origin");
  if (!sameBytes(encodeAuthoredSourceOriginSegmentV1(segment), owned)) {
    fail("malformed-witness", "origin segment is noncanonical");
  }
  return segment;
}

function decodePayload(bytes: Uint8Array): AuthoredSiteLineageWitnessPayloadV1 {
  const reader = new Reader(bytes);
  if (
    reader.text("domain") !== AUTHORED_SITE_LINEAGE_WITNESS_DOMAIN ||
    reader.uint("revision") !== 1
  ) {
    fail("malformed-witness", "domain or revision is invalid");
  }
  const fromHead = decodeHead(reader.bytesValue("fromHead"));
  const toHead = decodeHead(reader.bytesValue("toHead"));
  const previousSourceManifestId = reader.text("previousSourceManifestId") as `sm1_b3:${string}`;
  const nextSourceManifestId = reader.text("nextSourceManifestId") as `sm1_b3:${string}`;
  const previous = decodeAddress(reader.bytesValue("previous"));
  const next = decodeAddress(reader.bytesValue("next"));
  const previousSpanFingerprint = reader.text(
    "previousSpanFingerprint",
  ) as AuthoredSiteSpanFingerprint;
  const nextSpanFingerprint = reader.text("nextSpanFingerprint") as AuthoredSiteSpanFingerprint;
  const count = reader.uint("originMap.count");
  if (count === 0 || count > MAX_ARRAY_ITEMS || count > reader.remaining()) {
    fail("invalid-origin-map", "originMap count is invalid");
  }
  const originMap = Array.from({ length: count }, (_, index) =>
    decodeAuthoredSourceOriginSegmentV1(reader.bytesValue(`originMap[${index}]`)),
  );
  reader.done("lineage witness payload");
  const result = payload({
    revision: 1,
    fromHead,
    toHead,
    previousSourceManifestId,
    nextSourceManifestId,
    previous,
    next,
    previousSpanFingerprint,
    nextSpanFingerprint,
    originMap: originMap as [AuthoredSourceOriginSegmentV1, ...AuthoredSourceOriginSegmentV1[]],
  });
  if (!sameBytes(encodePayload(result), bytes))
    fail("malformed-witness", "payload is noncanonical");
  return result;
}

function decodeAddress(bytes: Uint8Array): AuthoredSiteAddress {
  return decodeAuthoredSiteAddress(bytes);
}

export function encodeAuthoredSiteLineageWitness(value: AuthoredSiteLineageWitnessV1): Uint8Array {
  const witness = validateAuthoredSiteLineageWitness(value);
  return concat([lpText(witness.witnessId), lpBytes(encodePayload(witness))]);
}

export function decodeAuthoredSiteLineageWitness(bytes: Uint8Array): AuthoredSiteLineageWitnessV1 {
  const owned = ownCanonicalBytes(bytes, "encoded lineage witness");
  const reader = new Reader(owned);
  const recorded = reader.text("witnessId");
  const witness = authoredSiteLineageWitness(decodePayload(reader.bytesValue("payload")));
  reader.done("lineage witness");
  if (
    recorded !== witness.witnessId ||
    !sameBytes(encodeAuthoredSiteLineageWitness(witness), owned)
  ) {
    fail("witness-id-mismatch", "encoded witness digest or bytes do not match");
  }
  return witness;
}

function sameHead(left: FinalProjectHeadRefV2, right: FinalProjectHeadRefV2): boolean {
  return sameBytes(encodeHead(left), encodeHead(right));
}

async function ensureSource(tree: ProjectSourceTreeV1): Promise<void> {
  // ProjectSourceTreeV1 has no runtime immutability brand. Reverify every
  // caller-supplied closure rather than allowing mutation behind a WeakSet hit.
  await verifyProjectSourceClosure(tree);
}

interface RetainedSourceText {
  readonly bytes: Uint8Array;
  readonly text: string;
}

function sourceText(bytes: Uint8Array, at: string): string {
  try {
    // A fatal decode that keeps a BOM (`ignoreBOM`) re-encodes to exactly its input.
    return DECODER.decode(bytes);
  } catch {
    return fail("source-mismatch", `${at} is not strict UTF-8`);
  }
}

function retainedSourceText(
  tree: ProjectSourceTreeV1,
  modulePath: string,
  cache: Map<string, RetainedSourceText>,
  at: string,
): RetainedSourceText {
  const retained = cache.get(modulePath);
  if (retained !== undefined) return retained;
  const bytes = readProjectSourceBytes(tree, modulePath);
  if (bytes === null) fail("source-mismatch", `${at} module is absent`);
  const value = Object.freeze({ bytes, text: sourceText(bytes, at) });
  cache.set(modulePath, value);
  return value;
}

function splitsSurrogatePair(value: string, offset: number): boolean {
  if (offset <= 0 || offset >= value.length) return false;
  const previous = value.charCodeAt(offset - 1);
  const next = value.charCodeAt(offset);
  return previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}

function sourceCodeUnitSlice(value: string, range: AuthoredSourceRangeV1, at: string): Uint8Array {
  if (
    range.end > value.length ||
    splitsSurrogatePair(value, range.start) ||
    splitsSurrogatePair(value, range.end)
  )
    fail("source-mismatch", `${at} range is not on valid UTF-16 code-unit boundaries`);
  return ENCODER.encode(value.slice(range.start, range.end));
}

function modulePathOf(row: AuthoredSiteRosterRow): string {
  return row.ref.container.kind === "module"
    ? row.ref.container.modulePath
    : row.ref.container.declaration.modulePath;
}

async function endpointFingerprint(
  rosterValue: AuthoredSiteRoster,
  addressValue: AuthoredSiteAddress,
  source: ProjectSourceTreeV1,
  sourceCache = new Map<string, RetainedSourceText>(),
  verifySource = true,
): Promise<AuthoredSiteSpanFingerprint> {
  const roster = validateAuthoredSiteRoster(rosterValue);
  const address = validateAuthoredSiteAddress(addressValue);
  const row = resolveAuthoredSiteAddress(roster, address);
  return endpointFingerprintResolved(roster, address, row, source, sourceCache, verifySource);
}

async function endpointFingerprintResolved(
  roster: AuthoredSiteRoster,
  address: AuthoredSiteAddress,
  row: AuthoredSiteRosterRow,
  source: ProjectSourceTreeV1,
  sourceCache: Map<string, RetainedSourceText>,
  verifySource: boolean,
): Promise<AuthoredSiteSpanFingerprint> {
  if (verifySource) await ensureSource(source);
  const modulePath = modulePathOf(row);
  const file = lookupProjectSource(source, modulePath);
  if (file === null || file.kind !== "module") {
    fail("source-mismatch", "site span does not resolve in the exact retained module source");
  }
  const retained = retainedSourceText(source, modulePath, sourceCache, "site span");
  sourceCodeUnitSlice(retained.text, { modulePath, ...row.span }, "site span");
  return hashCanonicalId(
    "b3:",
    concat([
      lpText(AUTHORED_SITE_SPAN_DOMAIN),
      lpText(roster.rosterId),
      encodeAuthoredSiteRef(address.ref),
      lpText(modulePath),
      lpText(file.contentId),
      uvarint(row.span.start),
      uvarint(row.span.end),
    ]),
  ) as AuthoredSiteSpanFingerprint;
}

export async function authoredSiteSpanFingerprint(
  roster: AuthoredSiteRoster,
  address: AuthoredSiteAddress,
  source: ProjectSourceTreeV1,
): Promise<AuthoredSiteSpanFingerprint> {
  return endpointFingerprint(roster, address, source);
}

function rosterAddressIndex(
  roster: AuthoredSiteRoster,
): ReadonlyMap<string, AuthoredSiteRosterRow> {
  const result = new Map<string, AuthoredSiteRosterRow>();
  for (const row of roster.rows) {
    result.set(
      byteKey(encodeAuthoredSiteAddress({ rosterId: roster.rosterId, ref: row.ref })),
      row,
    );
  }
  return result;
}

function indexedRosterRow(
  roster: AuthoredSiteRoster,
  index: ReadonlyMap<string, AuthoredSiteRosterRow>,
  address: AuthoredSiteAddress,
): AuthoredSiteRosterRow {
  if (address.rosterId !== roster.rosterId)
    fail("endpoint-mismatch", "endpoint names the wrong roster");
  const row = index.get(byteKey(encodeAuthoredSiteAddress(address)));
  if (row === undefined) fail("endpoint-mismatch", "endpoint is absent from its exact roster");
  return row;
}

function declarationPairKey(pair: AuthoredDeclarationIdentityPairV1): Uint8Array {
  return concat([
    lpBytes(encodeAuthoredDeclarationRef(pair.previous)),
    lpBytes(encodeAuthoredDeclarationRef(pair.next)),
  ]);
}

function snapshotDeclaration(value: unknown, at: string): AuthoredDeclarationRef {
  let scope: unknown;
  try {
    const descriptor =
      typeof value === "object" && value !== null
        ? Object.getOwnPropertyDescriptor(value, "scope")
        : undefined;
    if (descriptor === undefined || !("value" in descriptor)) {
      return fail("basis-mismatch", `${at}.scope must be a data property`);
    }
    scope = descriptor.value;
  } catch {
    return fail("basis-mismatch", `${at} could not be snapshotted`);
  }
  const row = record(
    value,
    scope === "module"
      ? ["scope", "modulePath", "localName"]
      : ["scope", "modulePath", "componentName", "localName"],
    at,
  );
  const modulePath = canonicalModulePath(row.modulePath, `${at}.modulePath`);
  const localName = text(row.localName, `${at}.localName`);
  if (scope === "module") return Object.freeze({ scope, modulePath, localName });
  if (scope !== "component") fail("basis-mismatch", `${at}.scope is invalid`);
  return Object.freeze({
    scope,
    modulePath,
    componentName: text(row.componentName, `${at}.componentName`),
    localName,
  });
}

function snapshotDeclarationPair(value: unknown, at: string): AuthoredDeclarationIdentityPairV1 {
  const row = record(value, ["previous", "next"], at);
  return Object.freeze({
    previous: snapshotDeclaration(row.previous, `${at}.previous`),
    next: snapshotDeclaration(row.next, `${at}.next`),
  });
}

function declarationKey(value: AuthoredDeclarationRef): string {
  return byteKey(encodeAuthoredDeclarationRef(value));
}

function declarationPopulation(roster: AuthoredSiteRoster): ReadonlySet<string> {
  const result = new Set<string>();
  for (const row of roster.rows) {
    if (row.kind === "declaration") {
      for (const declaration of row.declarations) result.add(declarationKey(declaration));
    }
  }
  return result;
}

function validateOwnerPairs(
  previous: AuthoredSiteRosterRow,
  next: AuthoredSiteRosterRow,
  pairs: readonly AuthoredDeclarationIdentityPairV1[],
  previousRoster: AuthoredSiteRoster,
  nextRoster: AuthoredSiteRoster,
): boolean {
  const previousPopulation = declarationPopulation(previousRoster);
  const nextPopulation = declarationPopulation(nextRoster);
  const previousSeen = new Set<string>();
  const nextSeen = new Set<string>();
  for (const pair of pairs) {
    const left = declarationKey(pair.previous);
    const right = declarationKey(pair.next);
    if (
      !previousPopulation.has(left) ||
      !nextPopulation.has(right) ||
      previousSeen.has(left) ||
      nextSeen.has(right)
    ) {
      fail("basis-mismatch", "declaration pairs must be roster-member and bijective");
    }
    previousSeen.add(left);
    nextSeen.add(right);
  }
  const left = previous.ref.container;
  const right = next.ref.container;
  if (left.kind === "module" || right.kind === "module") {
    return (
      pairs.length === 0 &&
      left.kind === "module" &&
      right.kind === "module" &&
      left.modulePath === right.modulePath
    );
  }
  return (
    pairs.length === 1 &&
    declarationKey(pairs[0]!.previous) === declarationKey(left.declaration) &&
    declarationKey(pairs[0]!.next) === declarationKey(right.declaration)
  );
}

function elementClass(row: Extract<AuthoredSiteRosterRow, { kind: "element" }>): string {
  return row.head.kind;
}

function compatibleKinds(previous: AuthoredSiteRosterRow, next: AuthoredSiteRosterRow): boolean {
  if (previous.kind !== next.kind) return false;
  if (previous.kind === "declaration" && next.kind === "declaration")
    return previous.nfKind === next.nfKind;
  if (previous.kind === "statement" && next.kind === "statement")
    return previous.nfKind === next.nfKind;
  if (previous.kind === "element" && next.kind === "element") {
    return elementClass(previous) === elementClass(next);
  }
  return true;
}

function intersects(left: AuthoredSourceRangeV1, right: AuthoredSourceRangeV1): boolean {
  return left.modulePath === right.modulePath && left.start < right.end && right.start < left.end;
}

function covers(target: AuthoredSourceRangeV1, ranges: readonly AuthoredSourceRangeV1[]): boolean {
  const relevant = ranges
    .filter((range) => intersects(range, target))
    .map((range) => ({
      start: Math.max(range.start, target.start),
      end: Math.min(range.end, target.end),
    }))
    .sort((left, right) => left.start - right.start || left.end - right.end);
  let cursor = target.start;
  for (const range of relevant) {
    if (range.start > cursor) return false;
    cursor = Math.max(cursor, range.end);
  }
  return cursor >= target.end;
}

type OriginSide = "previous" | "next";
type OriginIndex = ReadonlyMap<string, readonly AuthoredSourceOriginSegmentV1[]>;

function originIndex(map: readonly AuthoredSourceOriginSegmentV1[], side: OriginSide): OriginIndex {
  const result = new Map<string, AuthoredSourceOriginSegmentV1[]>();
  for (const segment of map) {
    const ranges = result.get(segment[side].modulePath);
    if (ranges === undefined) result.set(segment[side].modulePath, [segment]);
    else ranges.push(segment);
  }
  for (const ranges of result.values()) {
    ranges.sort((left, right) => compareRangeLocations(left[side], right[side]));
  }
  return result;
}

function overlappingOrigins(
  index: OriginIndex,
  target: AuthoredSourceRangeV1,
  side: OriginSide,
): readonly AuthoredSourceOriginSegmentV1[] {
  const rows = index.get(target.modulePath) ?? [];
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (rows[middle]![side].start < target.start) low = middle + 1;
    else high = middle;
  }
  let start = low;
  if (start > 0 && rows[start - 1]![side].end > target.start) start -= 1;
  const result: AuthoredSourceOriginSegmentV1[] = [];
  for (let cursor = start; cursor < rows.length; cursor += 1) {
    const segment = rows[cursor]!;
    if (segment[side].start >= target.end) break;
    if (segment[side].end > target.start) result.push(segment);
  }
  return result;
}

function pairSpecificCoverage(
  map: readonly AuthoredSourceOriginSegmentV1[],
  previous: AuthoredSourceRangeV1,
  next: AuthoredSourceRangeV1,
): boolean {
  const previousIndex = originIndex(map, "previous");
  const nextIndex = originIndex(map, "next");
  const forward = overlappingOrigins(previousIndex, previous, "previous").map((segment) => {
    const start = Math.max(previous.start, segment.previous.start);
    const end = Math.min(previous.end, segment.previous.end);
    return {
      modulePath: segment.next.modulePath,
      start: segment.next.start + start - segment.previous.start,
      end: segment.next.start + end - segment.previous.start,
    };
  });
  const backward = overlappingOrigins(nextIndex, next, "next").map((segment) => {
    const start = Math.max(next.start, segment.next.start);
    const end = Math.min(next.end, segment.next.end);
    return {
      modulePath: segment.previous.modulePath,
      start: segment.previous.start + start - segment.next.start,
      end: segment.previous.start + end - segment.next.start,
    };
  });
  return (
    forward.every(
      (range) =>
        range.modulePath === next.modulePath && next.start <= range.start && range.end <= next.end,
    ) &&
    backward.every(
      (range) =>
        range.modulePath === previous.modulePath &&
        previous.start <= range.start &&
        range.end <= previous.end,
    ) &&
    covers(next, forward) &&
    covers(previous, backward)
  );
}

async function verifyOriginBytes(
  map: readonly AuthoredSourceOriginSegmentV1[],
  previousSource: ProjectSourceTreeV1,
  nextSource: ProjectSourceTreeV1,
  previousCache: Map<string, RetainedSourceText>,
  nextCache: Map<string, RetainedSourceText>,
): Promise<void> {
  for (const segment of map) {
    const previous = retainedSourceText(
      previousSource,
      segment.previous.modulePath,
      previousCache,
      "previous origin",
    );
    const next = retainedSourceText(nextSource, segment.next.modulePath, nextCache, "next origin");
    if (
      !sameBytes(
        sourceCodeUnitSlice(previous.text, segment.previous, "previous origin"),
        sourceCodeUnitSlice(next.text, segment.next, "next origin"),
      )
    )
      fail("source-mismatch", "an origin segment does not bind equal exact retained bytes");
  }
}

function snapshotVerificationBasis(
  value: AuthoredSiteLineageVerificationBasisV1,
): AuthoredSiteLineageVerificationBasisV1 {
  const row = record(
    value,
    [
      "previousSource",
      "nextSource",
      "previousRoster",
      "nextRoster",
      "authenticatedOriginMap",
      "declarationPairs",
    ],
    "verification basis",
  );
  const declarationPairs = [
    ...array(row.declarationPairs, "declarationPairs", snapshotDeclarationPair),
  ].sort((left, right) => byteCompare(declarationPairKey(left), declarationPairKey(right)));
  return Object.freeze({
    previousSource: snapshotDataGraph(
      row.previousSource,
      "basis.previousSource",
    ) as ProjectSourceTreeV1,
    nextSource: snapshotDataGraph(row.nextSource, "basis.nextSource") as ProjectSourceTreeV1,
    previousRoster: validateAuthoredSiteRoster(row.previousRoster),
    nextRoster: validateAuthoredSiteRoster(row.nextRoster),
    authenticatedOriginMap: canonicalOriginMap(
      row.authenticatedOriginMap,
      "authenticatedOriginMap",
    ),
    declarationPairs: Object.freeze(declarationPairs),
  });
}

/** Pure retained verification: hashes and reads supplied in-memory values only. */
export async function verifyAuthoredSiteLineageWitness(
  witnessValue: AuthoredSiteLineageWitnessV1,
  basisValue: AuthoredSiteLineageVerificationBasisV1,
): Promise<AuthoredSiteLineageWitnessV1> {
  const witness = validateAuthoredSiteLineageWitness(witnessValue);
  const basis = snapshotVerificationBasis(basisValue);
  const previousRoster = basis.previousRoster;
  const nextRoster = basis.nextRoster;
  const previousIndex = rosterAddressIndex(previousRoster);
  const nextIndex = rosterAddressIndex(nextRoster);
  await Promise.all([ensureSource(basis.previousSource), ensureSource(basis.nextSource)]);
  if (
    !sameHead(previousRoster.head, witness.fromHead) ||
    !sameHead(nextRoster.head, witness.toHead) ||
    previousRoster.rosterId !== witness.previous.rosterId ||
    nextRoster.rosterId !== witness.next.rosterId ||
    basis.previousSource.manifest.manifestId !== witness.previousSourceManifestId ||
    basis.nextSource.manifest.manifestId !== witness.nextSourceManifestId
  )
    fail("basis-mismatch", "heads, manifests, rosters, or endpoint addresses do not match");

  const declarationPairs = basis.declarationPairs;
  const previous = indexedRosterRow(previousRoster, previousIndex, witness.previous);
  const next = indexedRosterRow(nextRoster, nextIndex, witness.next);
  if (
    !compatibleKinds(previous, next) ||
    !validateOwnerPairs(previous, next, declarationPairs, previousRoster, nextRoster)
  ) {
    fail("endpoint-mismatch", "endpoint kind or declaration owner equations do not hold");
  }

  const authenticated = basis.authenticatedOriginMap;
  if (!sameBytes(encodeOriginMap(authenticated), encodeOriginMap(witness.originMap))) {
    fail("basis-mismatch", "retained origin map is not the authenticated change origin map");
  }
  const previousSourceCache = new Map<string, RetainedSourceText>();
  const nextSourceCache = new Map<string, RetainedSourceText>();
  await verifyOriginBytes(
    witness.originMap,
    basis.previousSource,
    basis.nextSource,
    previousSourceCache,
    nextSourceCache,
  );

  const previousFingerprint = await endpointFingerprintResolved(
    previousRoster,
    witness.previous,
    previous,
    basis.previousSource,
    previousSourceCache,
    false,
  );
  const nextFingerprint = await endpointFingerprintResolved(
    nextRoster,
    witness.next,
    next,
    basis.nextSource,
    nextSourceCache,
    false,
  );
  if (
    previousFingerprint !== witness.previousSpanFingerprint ||
    nextFingerprint !== witness.nextSpanFingerprint
  )
    fail("span-fingerprint-mismatch", "an endpoint span fingerprint does not match exact source");

  const previousRange = Object.freeze({
    modulePath: modulePathOf(previous),
    start: previous.span.start,
    end: previous.span.end,
  });
  const nextRange = Object.freeze({
    modulePath: modulePathOf(next),
    start: next.span.start,
    end: next.span.end,
  });
  if (
    previousRange.start === previousRange.end ||
    nextRange.start === nextRange.end ||
    !pairSpecificCoverage(witness.originMap, previousRange, nextRange)
  )
    fail(
      "invalid-origin-map",
      "the selected pair is not covered by its exact bidirectional origin mapping",
    );
  return witness;
}
