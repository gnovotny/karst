/**
 * Source Change: basis-relative create/replace/remove.
 *
 * This module canonicalizes and applies exact selected-source operations. It
 * does not prepare a project, lower Patch Envelope, or write history.
 */

import { uvarint } from "@karst/crypto";
import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";
import { ACCEPTED_PROJECT_SOURCE_LIMITS_V1 } from "@karst/atlas";
import {
  compareAuthoredSourceRangesV1,
  decodeAuthoredSourceOriginSegmentV1,
  encodeAuthoredSourceOriginSegmentV1,
  type AuthoredSourceOriginSegmentV1,
  type AuthoredSourceRangeV1,
} from "@karst/atlas";

import {
  CanonicalReader,
  compareBytes,
  compareText,
  concatBytes,
  denseArray,
  exactByteRecord,
  exactRecord,
  lengthPrefixedBytes,
  lengthPrefixedText,
  ownedBytes,
  requireCanonicalId,
  requireSafeInteger,
  requireText,
  sameBytes,
} from "./project-preparation-codec-internal.js";

export const SOURCE_CHANGE_KIND_V1 = "source-change" as const;
export const SOURCE_CHANGE_VERSION_V1 = 1 as const;
export const SOURCE_UNIT_OPERATIONS_V1 = Object.freeze([
  "create-source-unit",
  "replace-source-unit",
  "remove-source-unit",
] as const);

export type SourceUnitOperationV1 = (typeof SOURCE_UNIT_OPERATIONS_V1)[number];
export type SourceContentHashV1 = `b3:${string}`;
export type SelectedSourceKindV1 = "module" | "stylesheet";

export interface CreateSourceUnitChangeV1 {
  readonly operation: "create-source-unit";
  readonly path: string;
  readonly source: Uint8Array;
}

export interface ReplaceSourceUnitChangeV1 {
  readonly operation: "replace-source-unit";
  readonly path: string;
  readonly expectedContentHash: SourceContentHashV1;
  readonly source: Uint8Array;
}

export interface RemoveSourceUnitChangeV1 {
  readonly operation: "remove-source-unit";
  readonly path: string;
  readonly expectedContentHash: SourceContentHashV1;
}

export type SourceUnitChangeV1 =
  | CreateSourceUnitChangeV1
  | ReplaceSourceUnitChangeV1
  | RemoveSourceUnitChangeV1;

export interface SourceChangeV1 {
  readonly kind: typeof SOURCE_CHANGE_KIND_V1;
  readonly version: typeof SOURCE_CHANGE_VERSION_V1;
  readonly changes: readonly [SourceUnitChangeV1, ...SourceUnitChangeV1[]];
  /** Host-derived exact Patch origin; absent for an unwitnessed whole-source replacement. */
  readonly originMaps?: readonly (readonly [
    AuthoredSourceOriginSegmentV1,
    ...AuthoredSourceOriginSegmentV1[],
  ])[];
}

const SOURCE_CHANGE_DOMAIN_V1 = "source-change-v1";
const SOURCE_UNIT_OPERATION_SET_V1 = new Set<string>(SOURCE_UNIT_OPERATIONS_V1);
const SOURCE_OPERATIONS = new WeakSet<object>();
const UTF8 = new TextEncoder();
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const CREATE_TAG = 0;
const REPLACE_TAG = 1;
const REMOVE_TAG = 2;
const MAX_ORIGIN_SEGMENTS_V1 = ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxDeltaRows;
const MAX_ORIGIN_MAP_BYTES_V1 = ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxSourceBlobBytes;
const MAX_ORIGIN_AGGREGATE_BYTES_V1 = ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxAggregateSourceBytes;
const MAX_ORIGIN_SEGMENT_BYTES_V1 = ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathUtf8Bytes * 2 + 64;
const MAX_ENCODED_SOURCE_CHANGE_BYTES_V1 =
  ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxAggregateSourceBytes * 2 +
  ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxDeltaRows *
    (ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathUtf8Bytes + 128);

function selectedSourceKind(path: string): SelectedSourceKindV1 {
  if (path.endsWith(".d.ts") || path.endsWith(".module.css")) {
    throw new TypeError(`unsupported source change path ${JSON.stringify(path)}`);
  }
  if (path.endsWith(".ts") || path.endsWith(".tsx")) return "module";
  if (path.endsWith(".css")) return "stylesheet";
  throw new TypeError(`unsupported source change path ${JSON.stringify(path)}`);
}

function sourcePayloadBytes(change: SourceUnitChangeV1): number {
  return change.operation === "remove-source-unit" ? 0 : change.source.byteLength;
}

function assertBoundedChangeSourceBytes(changes: readonly SourceUnitChangeV1[]): void {
  const totalBytes = changes.reduce((sum, change) => sum + sourcePayloadBytes(change), 0);
  if (
    !Number.isSafeInteger(totalBytes) ||
    totalBytes > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxAggregateSourceBytes
  ) {
    throw new RangeError("source change exceeds the selected source byte limit");
  }
}

function selectedSourcePath(value: unknown, label: string): string {
  const path = requireText(value, label, { nonempty: true });
  if (
    !isPortableLogicalPath(path) ||
    UTF8.encode(path).byteLength > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathUtf8Bytes ||
    path.split("/").length > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathSegments
  ) {
    throw new TypeError(`${label} must be a bounded canonical project-relative path`);
  }
  selectedSourceKind(path);
  return path;
}

function strictUtf8Source(bytesValue: unknown, label: string): Uint8Array {
  const bytes = ownedBytes(bytesValue, label);
  if (bytes.byteLength > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxSourceBlobBytes) {
    throw new RangeError(`${label} exceeds the selected source blob limit`);
  }
  // A fatal decode that keeps a BOM (`ignoreBOM`) accepts exactly the UTF-8 byte strings.
  try {
    UTF8_FATAL.decode(bytes);
  } catch {
    throw new TypeError(`${label} must be UTF-8`);
  }
  return bytes;
}

function frozenSourceOperation<T extends Readonly<Record<string, unknown>>>(
  members: T,
  sourceBytes: Uint8Array,
): T & { readonly source: Uint8Array } {
  if (Object.prototype.hasOwnProperty.call(members, "source")) {
    throw new TypeError("source operation members cannot contain source");
  }
  const owned = ownedBytes(sourceBytes, "source change source");
  const record = { ...members } as T & { readonly source: Uint8Array };
  Object.defineProperty(record, "source", {
    configurable: false,
    enumerable: true,
    get: () => Uint8Array.from(owned),
  });
  SOURCE_OPERATIONS.add(record);
  return Object.freeze(record);
}

function sourceOperationRecord(
  value: unknown,
  label: string,
  required: readonly string[],
): Readonly<Record<string, unknown>> {
  if (typeof value === "object" && value !== null && SOURCE_OPERATIONS.has(value)) {
    const change = value as CreateSourceUnitChangeV1 | ReplaceSourceUnitChangeV1;
    const materialized: Record<string, unknown> = {
      operation: change.operation,
      path: change.path,
      source: change.source,
    };
    if (change.operation === "replace-source-unit") {
      materialized.expectedContentHash = change.expectedContentHash;
    }
    return exactRecord(materialized, label, required);
  }
  return exactByteRecord(value, label, required);
}

function canonicalCreateChange(
  record: Readonly<Record<string, unknown>>,
  label: string,
): CreateSourceUnitChangeV1 {
  const path = selectedSourcePath(record.path, `${label}.path`);
  const source = strictUtf8Source(record.source, `${label}.source`);
  return frozenSourceOperation({ operation: "create-source-unit" as const, path }, source);
}

function canonicalReplaceChange(
  record: Readonly<Record<string, unknown>>,
  label: string,
): ReplaceSourceUnitChangeV1 {
  const path = selectedSourcePath(record.path, `${label}.path`);
  const expectedContentHash = requireCanonicalId(
    "b3:",
    record.expectedContentHash,
    `${label}.expectedContentHash`,
  );
  const source = strictUtf8Source(record.source, `${label}.source`);
  return frozenSourceOperation(
    {
      operation: "replace-source-unit" as const,
      path,
      expectedContentHash,
    },
    source,
  );
}

function canonicalRemoveChange(
  record: Readonly<Record<string, unknown>>,
  label: string,
): RemoveSourceUnitChangeV1 {
  return Object.freeze({
    operation: "remove-source-unit" as const,
    path: selectedSourcePath(record.path, `${label}.path`),
    expectedContentHash: requireCanonicalId(
      "b3:",
      record.expectedContentHash,
      `${label}.expectedContentHash`,
    ),
  });
}

function canonicalSourceUnitChange(value: unknown, label: string): SourceUnitChangeV1 {
  if (typeof value !== "object" || value === null) {
    throw new TypeError(`${label} must be a plain record`);
  }
  const operationValue = SOURCE_OPERATIONS.has(value)
    ? (value as { readonly operation?: unknown }).operation
    : exactRecord(value, label, ["operation"], ["path", "expectedContentHash", "source"]).operation;
  if (typeof operationValue !== "string" || !SOURCE_UNIT_OPERATION_SET_V1.has(operationValue)) {
    throw new TypeError(`${label}.operation is unsupported`);
  }
  if (operationValue === "create-source-unit") {
    return canonicalCreateChange(
      sourceOperationRecord(value, label, ["operation", "path", "source"]),
      label,
    );
  }
  if (operationValue === "replace-source-unit") {
    return canonicalReplaceChange(
      sourceOperationRecord(value, label, ["operation", "path", "expectedContentHash", "source"]),
      label,
    );
  }
  return canonicalRemoveChange(
    exactRecord(value, label, ["operation", "path", "expectedContentHash"]),
    label,
  );
}

function assertUniqueChangePaths(changes: readonly SourceUnitChangeV1[]): void {
  for (let index = 1; index < changes.length; index += 1) {
    if (changes[index - 1]!.path === changes[index]!.path) {
      throw new TypeError(`duplicate source change path ${JSON.stringify(changes[index]!.path)}`);
    }
  }
}

type SourceChangeOriginMapV1 = readonly [
  AuthoredSourceOriginSegmentV1,
  ...AuthoredSourceOriginSegmentV1[],
];

function canonicalOriginRange(value: unknown, label: string): AuthoredSourceRangeV1 {
  const record = exactRecord(value, label, ["modulePath", "start", "end"]);
  const start = requireSafeInteger(record.start, `${label}.start`);
  const end = requireSafeInteger(record.end, `${label}.end`);
  if (end <= start) throw new TypeError(`${label} must be a non-empty ordered range`);
  return Object.freeze({
    modulePath: selectedSourcePath(record.modulePath, `${label}.modulePath`),
    start,
    end,
  });
}

function canonicalOriginSegment(value: unknown, label: string): AuthoredSourceOriginSegmentV1 {
  const record = exactRecord(value, label, ["previous", "next"]);
  return Object.freeze({
    previous: canonicalOriginRange(record.previous, `${label}.previous`),
    next: canonicalOriginRange(record.next, `${label}.next`),
  });
}

function compareOriginSegments(
  left: AuthoredSourceOriginSegmentV1,
  right: AuthoredSourceOriginSegmentV1,
): number {
  const previous = compareAuthoredSourceRangesV1(left.previous, right.previous);
  return previous === 0 ? compareAuthoredSourceRangesV1(left.next, right.next) : previous;
}

function compareOriginLocations(left: AuthoredSourceRangeV1, right: AuthoredSourceRangeV1): number {
  const path = compareText(left.modulePath, right.modulePath);
  return path === 0 ? left.start - right.start || left.end - right.end : path;
}

function assertOriginRangesNonoverlap(
  maps: readonly SourceChangeOriginMapV1[],
  side: "previous" | "next",
): void {
  const ranges = maps
    .flatMap((map) => map.map((segment) => segment[side]))
    .sort(compareOriginLocations);
  for (let index = 1; index < ranges.length; index += 1) {
    const previous = ranges[index - 1]!;
    const current = ranges[index]!;
    if (previous.modulePath === current.modulePath && current.start < previous.end) {
      throw new TypeError(`source change origin maps overlap on the ${side} side`);
    }
  }
}

function encodeSourceChangeOriginMap(map: readonly AuthoredSourceOriginSegmentV1[]): Uint8Array {
  return concatBytes([
    uvarint(map.length),
    ...map.map((segment) => lengthPrefixedBytes(encodeAuthoredSourceOriginSegmentV1(segment))),
  ]);
}

export function canonicalSourceChangeV1(value: unknown): SourceChangeV1 {
  const record = exactRecord(
    value,
    "source change",
    ["kind", "version", "changes"],
    ["originMaps"],
  );
  if (record.kind !== SOURCE_CHANGE_KIND_V1) {
    throw new TypeError("source change kind must be source-change");
  }
  if (record.version !== SOURCE_CHANGE_VERSION_V1) {
    throw new TypeError("source change version must be 1");
  }
  const inputs = denseArray(
    record.changes,
    "source change.changes",
    ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxDeltaRows,
  );
  if (inputs.length === 0) throw new TypeError("source change must contain at least one operation");
  if (inputs.length > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxDeltaRows) {
    throw new RangeError("source change exceeds the selected delta limit");
  }
  const changes = inputs
    .map((entry, index) => canonicalSourceUnitChange(entry, `source change.changes[${index}]`))
    .sort((left, right) => compareText(left.path, right.path));
  assertUniqueChangePaths(changes);
  assertBoundedChangeSourceBytes(changes);
  const originMapInputs =
    record.originMaps === undefined
      ? undefined
      : denseArray(
          record.originMaps,
          "source change.originMaps",
          ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxDeltaRows,
        );
  if (originMapInputs?.length === 0) {
    throw new TypeError("source change origin maps must not be empty");
  }
  if (originMapInputs !== undefined && originMapInputs.length > changes.length) {
    throw new RangeError("source change origin map count exceeds its change count");
  }
  let aggregateSegments = 0;
  let aggregateOriginBytes = 0;
  const encodedOriginMaps = originMapInputs
    ?.map((map, mapIndex) => {
      const segmentInputs = denseArray(
        map,
        `source change.originMaps[${mapIndex}]`,
        MAX_ORIGIN_SEGMENTS_V1,
      );
      aggregateSegments += segmentInputs.length;
      if (aggregateSegments > MAX_ORIGIN_SEGMENTS_V1) {
        throw new RangeError("source change origin maps exceed the aggregate segment limit");
      }
      const segments = segmentInputs
        .map((segment, segmentIndex) =>
          canonicalOriginSegment(segment, `source change.originMaps[${mapIndex}][${segmentIndex}]`),
        )
        .sort(compareOriginSegments);
      if (segments.length === 0) throw new TypeError("source change origin maps must not be empty");
      const canonical = Object.freeze(segments) as SourceChangeOriginMapV1;
      const encoded = encodeSourceChangeOriginMap(canonical);
      if (encoded.byteLength > MAX_ORIGIN_MAP_BYTES_V1) {
        throw new RangeError("source change origin map exceeds its byte limit");
      }
      aggregateOriginBytes += encoded.byteLength;
      if (aggregateOriginBytes > MAX_ORIGIN_AGGREGATE_BYTES_V1) {
        throw new RangeError("source change origin maps exceed the aggregate byte limit");
      }
      return Object.freeze({ canonical, encoded });
    })
    .sort((left, right) => compareBytes(left.encoded, right.encoded));
  for (let index = 1; index < (encodedOriginMaps?.length ?? 0); index += 1) {
    if (
      compareBytes(encodedOriginMaps![index - 1]!.encoded, encodedOriginMaps![index]!.encoded) === 0
    ) {
      throw new TypeError("source change contains a duplicate origin map");
    }
  }
  const originMaps = encodedOriginMaps?.map((row) => row.canonical);
  if (originMaps !== undefined) {
    assertOriginRangesNonoverlap(originMaps, "previous");
    assertOriginRangesNonoverlap(originMaps, "next");
  }
  return Object.freeze({
    kind: SOURCE_CHANGE_KIND_V1,
    version: SOURCE_CHANGE_VERSION_V1,
    changes: Object.freeze(changes) as SourceChangeV1["changes"],
    ...(originMaps === undefined ? {} : { originMaps: Object.freeze(originMaps) }),
  });
}

function encodeSourceUnitChange(change: SourceUnitChangeV1): Uint8Array {
  if (change.operation === "create-source-unit") {
    return concatBytes([
      uvarint(CREATE_TAG),
      lengthPrefixedText(change.path),
      lengthPrefixedBytes(change.source),
    ]);
  }
  if (change.operation === "replace-source-unit") {
    return concatBytes([
      uvarint(REPLACE_TAG),
      lengthPrefixedText(change.path),
      lengthPrefixedText(change.expectedContentHash),
      lengthPrefixedBytes(change.source),
    ]);
  }
  return concatBytes([
    uvarint(REMOVE_TAG),
    lengthPrefixedText(change.path),
    lengthPrefixedText(change.expectedContentHash),
  ]);
}

function decodeSourceUnitChange(bytes: Uint8Array, label: string): SourceUnitChangeV1 {
  const reader = new CanonicalReader(bytes, label);
  const tag = reader.readUvarint("operation", REMOVE_TAG);
  const path = reader.readText("path");
  if (tag === CREATE_TAG) {
    const source = reader.readBytes("source", ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxSourceBlobBytes);
    reader.finish();
    return canonicalSourceUnitChange(
      {
        operation: "create-source-unit",
        path,
        source,
      },
      label,
    );
  }
  const expectedContentHash = reader.readText("expectedContentHash");
  if (tag === REPLACE_TAG) {
    const source = reader.readBytes("source", ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxSourceBlobBytes);
    reader.finish();
    return canonicalSourceUnitChange(
      {
        operation: "replace-source-unit",
        path,
        expectedContentHash,
        source,
      },
      label,
    );
  }
  reader.finish();
  return canonicalSourceUnitChange(
    {
      operation: "remove-source-unit",
      path,
      expectedContentHash,
    },
    label,
  );
}

export function encodeSourceChangeV1(value: unknown): Uint8Array {
  const canonical = canonicalSourceChangeV1(value);
  return concatBytes([
    lengthPrefixedText(SOURCE_CHANGE_DOMAIN_V1),
    uvarint(SOURCE_CHANGE_VERSION_V1),
    uvarint(canonical.changes.length),
    ...canonical.changes.map((change) => lengthPrefixedBytes(encodeSourceUnitChange(change))),
    ...(canonical.originMaps === undefined
      ? []
      : [
          uvarint(canonical.originMaps.length),
          ...canonical.originMaps.map((map) =>
            lengthPrefixedBytes(encodeSourceChangeOriginMap(map)),
          ),
        ]),
  ]);
}

export function decodeSourceChangeV1(bytesValue: Uint8Array): SourceChangeV1 {
  if (
    !(bytesValue instanceof Uint8Array) ||
    bytesValue.byteLength > MAX_ENCODED_SOURCE_CHANGE_BYTES_V1
  ) {
    throw new RangeError("source change bytes exceed the encoded byte limit");
  }
  const bytes = ownedBytes(bytesValue, "source change bytes");
  const reader = new CanonicalReader(bytes, "source change");
  if (reader.readText("domain") !== SOURCE_CHANGE_DOMAIN_V1) {
    throw new TypeError("source change domain is invalid");
  }
  if (reader.readUvarint("version", SOURCE_CHANGE_VERSION_V1) !== SOURCE_CHANGE_VERSION_V1) {
    throw new TypeError("source change version must be 1");
  }
  const count = reader.readUvarint("change count", ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxDeltaRows);
  const changes = Array.from({ length: count }, (_, index) => {
    // The row includes metadata; the payload limit applies to its inner bytes.
    return decodeSourceUnitChange(
      reader.readBytes(`changes[${index}]`),
      `source change.changes[${index}]`,
    );
  });
  const originMapCount =
    reader.remaining() === 0
      ? undefined
      : reader.readUvarint("origin map count", ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxDeltaRows);
  if (originMapCount === 0) {
    throw new TypeError("source change contains trailing bytes");
  }
  if (originMapCount !== undefined && originMapCount > changes.length) {
    throw new RangeError("source change origin map count exceeds its change count");
  }
  let aggregateOriginSegments = 0;
  const originMaps =
    originMapCount === undefined
      ? undefined
      : Array.from({ length: originMapCount }, (_, mapIndex) => {
          const mapReader = new CanonicalReader(
            reader.readBytes(`originMaps[${mapIndex}]`, MAX_ORIGIN_MAP_BYTES_V1),
            `source change.originMaps[${mapIndex}]`,
          );
          const segmentCount = mapReader.readUvarint("segment count", MAX_ORIGIN_SEGMENTS_V1);
          aggregateOriginSegments += segmentCount;
          if (aggregateOriginSegments > MAX_ORIGIN_SEGMENTS_V1) {
            throw new RangeError("source change origin maps exceed the aggregate segment limit");
          }
          const segments = Array.from({ length: segmentCount }, (_, segmentIndex) =>
            decodeAuthoredSourceOriginSegmentV1(
              mapReader.readBytes(`segments[${segmentIndex}]`, MAX_ORIGIN_SEGMENT_BYTES_V1),
            ),
          );
          mapReader.finish();
          return segments;
        });
  reader.finish();
  const canonical = canonicalSourceChangeV1({
    kind: SOURCE_CHANGE_KIND_V1,
    version: SOURCE_CHANGE_VERSION_V1,
    changes,
    ...(originMaps === undefined ? {} : { originMaps }),
  });
  if (!sameBytes(encodeSourceChangeV1(canonical), bytes)) {
    throw new TypeError("source change is noncanonical");
  }
  return canonical;
}
