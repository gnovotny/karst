/**
 * NF successor message: the one exchange that delivers
 * interpreted code to a host, for application releases, application previews, program mounts and server
 * hosts alike. It carries the successor NF record, the bytes of every unit the host's basis
 * record lacks, the state-correspondence evidence and the exchange binding.
 *
 * One byte form. The issuer writes the message by splicing the retained canonical record and unit
 * bytes between canonical JSON of the small head fields, with no re-encode of the content
 * (`encodeNfSuccessorV1` takes the retained `Uint8Array`s). The host does one `JSON.parse`;
 * each `bytes` member is then the already-parsed record or unit value, which the unit/record
 * decoders accept as is. Hosts key units by the issuer's ids and do not re-hash them:
 * `verify: "issuer"`. `verify: "stored"` additionally re-encodes canonically and checks
 * every carried id against its content, refusing `noncanonical` or `id-mismatch`.
 *
 * Against a basis the host holds, the record may travel as its delta from the basis record (see
 * "Record delta"); the host rebuilds the record and checks it against its id. A unit may travel as
 * its delta from the basis unit of its path (`nf-delta.ts`), which the host applies to the
 * unit it holds and keys by the issuer's id.
 *
 * `activationId` and the other exchange-specific fields live in `binding`, outside the
 * content-addressed parts, so units and records are shareable across browsers.
 *
 * Refusals are KST_EXECUTION_UNIT_UNDECODABLE (`nf-unit.ts`). Browser-safe: no Node imports.
 */
import { canonicalJsonBytes, canonicalJsonText, isCanonicalId } from "@karst/crypto";
import {
  AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1,
  isReleaseImageId,
  ownProgramClientLibrariesV1,
  type ProgramClientLibrariesV1,
  nfRecordIdOf,
  nfUnitIdOf,
  ownCatalogSourceCorrespondenceV1,
  validateAuthoredSiteRef,
  type CatalogSourceCorrespondenceV1,
  type InterpreterRecordCorrespondenceV1,
  type NfRecordId,
  type NfUnitId,
  type ReleaseImageId,
} from "@karst/atlas";

import type { ProgramAcceptedSelector } from "./program-shared";
import {
  ownProgramNativeQuerySources,
  type ProgramNativeQuerySource,
} from "./program-native-query-source";
import {
  applyFieldDeltaV1,
  applyNfUnitDeltaV1,
  fieldDeltaV1,
  type NfFieldDeltaV1,
  type NfUnitDeltaV1,
} from "./nf-delta";
import type { JsonValue } from "./json-value";
import type { NormNode } from "./node";
import {
  arr,
  b3,
  decodeNfRecordRootValueV1,
  decodeUnitValue,
  encodeNfUnitV1,
  json,
  oneOf,
  ordered,
  parseInput,
  rebuiltNfRecordBytesV1,
  RECORD_KEYS,
  RECORD_ROW_KEYS,
  refuse,
  rec,
  sortedBy,
  str,
  uint,
  NfUnitError,
  type DecodedNfUnitV1,
  type NfDecodeOptionsV1,
  type NfRecordV1,
  type NfUnitV1,
} from "./nf-unit";

export const NF_SUCCESSOR_ABI = "nf-successor/6" as const;

/**
 * Release or revision reference of an application exchange, as the browser protocol defines it
 * (`browser-shell` `ProjectBrowserReleaseV1`, which this package cannot import). Carried as plain
 * JSON; the application client exchange narrows it.
 */
export type NfOpaqueRefV1 = { readonly [key: string]: JsonValue };

/**
 * State-correspondence evidence for the transition `previous` to `next`: the record-keyed evidence
 * `@karst/atlas` consumes (`deriveInterpreterStateCorrespondenceFromRecordsV1`). `step`
 * replaces the revision-1 "same seq implies candidate" rule.
 */
export type NfCorrespondenceV1 = InterpreterRecordCorrespondenceV1;

export type NfExchangeBindingV1 =
  | { readonly kind: "release"; readonly revision: NfOpaqueRefV1 }
  | {
      readonly kind: "preview";
      readonly epoch: string;
      readonly callId: string;
      readonly release: NfOpaqueRefV1;
      /** Host-issued projection manifest; presence requires inert provisional interaction. */
      readonly partialProjectionId?: string;
    }
  | {
      readonly kind: "program-client";
      readonly programRevisionId: `mpr1_b3:${string}`;
      readonly predecessorProgramRevisionId: `mpr1_b3:${string}` | null;
      readonly clientReleaseImageId: ReleaseImageId;
      readonly acceptedSelector: ProgramAcceptedSelector;
      readonly activationId: string;
      /**
       * The client projection's native Router query sources (the envelope's former
       * `nativeQuerySources`): each names the application callable it reads by an id that binds
       * the application declaration, which no program unit carries. Sorted by `querySourceId`.
       */
      readonly querySources: readonly ProgramNativeQuerySource[];
      readonly clientLibraries?: ProgramClientLibrariesV1;
      readonly stream?: {
        readonly streamId: string;
        readonly seq: number;
        readonly partialProjectionId?: string;
      };
    }
  | {
      readonly kind: "server";
      readonly sourceReleaseImageId: ReleaseImageId;
      readonly acceptedSelector: ProgramAcceptedSelector;
      /**
       * A program server activation: its revision and host-issued activation id, and the server
       * projection's native query sources (as `program-client.querySources`: their ids bind the
       * application declarations, which no program unit carries). Sorted by `querySourceId`.
       */
      readonly program?: {
        readonly programRevisionId: `mpr1_b3:${string}`;
        readonly activationId: string;
        readonly querySources: readonly ProgramNativeQuerySource[];
      };
    };

/**
 * The target record as its change from the basis record (`nfRecordDeltaV1`), over
 * the record's keyed row tables (`units`, `entries`, ...).
 */
export type NfRecordDeltaV1 = NfFieldDeltaV1;

/** A carried unit: its canonical value, or its delta from the basis unit `basis` the host holds. */
export type NfCarriedUnitV1 =
  | { readonly id: NfUnitId; readonly bytes: JsonValue }
  | {
      readonly id: NfUnitId;
      readonly basis: NfUnitId;
      readonly delta: NfUnitDeltaV1;
    };

/** Wire form: `bytes` members are the parsed record and unit values. */
export interface NfSuccessorV1 {
  readonly abi: typeof NF_SUCCESSOR_ABI;
  readonly projection: "client" | "server";
  /** The record the issuer computed against: the host's reported or last-activated record. */
  readonly basis: NfRecordId | null;
  /**
   * The whole record (its stored root and every host-binding part the root names, by part id), or
   * (against a non-null `basis`) its delta from the basis record.
   */
  readonly record:
    | {
        readonly id: NfRecordId;
        readonly bytes: JsonValue;
        readonly parts: readonly { readonly id: `b3:${string}`; readonly bytes: JsonValue }[];
      }
    | { readonly id: NfRecordId; readonly delta: NfRecordDeltaV1 };
  /** Only the units `basis` lacks, by `id`. */
  readonly units: readonly NfCarriedUnitV1[];
  /** `null` when the host has no basis to correspond with (every unit is sent against nothing). */
  readonly correspondence: NfCorrespondenceV1 | null;
  readonly binding: NfExchangeBindingV1;
}

/** Encode input: the issuer's retained canonical record and unit bytes, spliced without re-encoding. */
export interface NfSuccessorPartsV1 extends Omit<NfSuccessorV1, "record" | "units"> {
  readonly record:
    | {
        readonly id: NfRecordId;
        readonly bytes: Uint8Array;
        readonly parts: ReadonlyMap<`b3:${string}`, Uint8Array>;
      }
    | { readonly id: NfRecordId; readonly delta: NfRecordDeltaV1 };
  readonly units: readonly (
    | { readonly id: NfUnitId; readonly bytes: Uint8Array }
    | {
        readonly id: NfUnitId;
        readonly basis: NfUnitId;
        readonly delta: NfUnitDeltaV1;
      }
  )[];
}

export interface DecodedNfSuccessorV1 extends Omit<NfSuccessorV1, "record" | "units"> {
  readonly record: { readonly id: NfRecordId; readonly value: NfRecordV1 };
  readonly units: readonly {
    readonly id: NfUnitId;
    readonly unit: NfUnitV1;
    readonly node: NormNode;
  }[];
}

// ── Head validation ─────────────────────────────────────────────────────────

const PROGRAM_REVISION_ID = /^mpr1_b3:[0-9a-f]{32}$/u;
const ACTIVATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function programRevisionId(value: unknown, field: string): `mpr1_b3:${string}` {
  if (typeof value !== "string" || !PROGRAM_REVISION_ID.test(value)) refuse("malformed", field);
  return value as `mpr1_b3:${string}`;
}

function activationId(value: unknown, field: string): string {
  if (typeof value !== "string" || !ACTIVATION_ID.test(value)) refuse("malformed", field);
  return value;
}

function releaseImageId(value: unknown, field: string): ReleaseImageId {
  if (!isReleaseImageId(value)) refuse("malformed", field);
  return value;
}

function selector(value: unknown, field: string): ProgramAcceptedSelector {
  const row = rec(value, ["acceptedRecordId", "acceptedRevisionId"], [], field);
  if (
    !isCanonicalId("apr2_b3:", row.acceptedRevisionId) ||
    !isCanonicalId("aprr3_b3:", row.acceptedRecordId)
  ) {
    refuse("malformed", field);
  }
  return Object.freeze({
    acceptedRevisionId: row.acceptedRevisionId as ProgramAcceptedSelector["acceptedRevisionId"],
    acceptedRecordId: row.acceptedRecordId as ProgramAcceptedSelector["acceptedRecordId"],
  });
}

function querySources(value: unknown, field: string): readonly ProgramNativeQuerySource[] {
  try {
    return ownProgramNativeQuerySources(value);
  } catch {
    return refuse("malformed", field);
  }
}

function clientLibraries(value: unknown, field: string): ProgramClientLibrariesV1 {
  try {
    return ownProgramClientLibrariesV1(value);
  } catch {
    return refuse("malformed", field);
  }
}

function opaqueRef(value: unknown, field: string): NfOpaqueRefV1 {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    refuse("malformed", field);
  return json(value, field) as NfOpaqueRefV1;
}

function partialProjection(
  row: Record<string, unknown>,
  field: string,
): { readonly partialProjectionId?: string } {
  if (!Object.hasOwn(row, "partialProjectionId")) return {};
  if (!isCanonicalId("pcp1_b3:", row.partialProjectionId))
    refuse("malformed", `${field}.partialProjectionId`);
  return { partialProjectionId: row.partialProjectionId as string };
}

function ownBinding(value: unknown, field: string): NfExchangeBindingV1 {
  const kind =
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>).kind
      : undefined;
  if (kind === "release") {
    const row = rec(value, ["kind", "revision"], [], field);
    return Object.freeze({ kind, revision: opaqueRef(row.revision, `${field}.revision`) });
  }
  if (kind === "preview") {
    const row = rec(value, ["kind", "epoch", "callId", "release"], ["partialProjectionId"], field);
    return Object.freeze({
      kind,
      epoch: str(row.epoch, `${field}.epoch`),
      callId: str(row.callId, `${field}.callId`),
      release: opaqueRef(row.release, `${field}.release`),
      ...partialProjection(row, field),
    });
  }
  if (kind === "program-client") {
    const row = rec(
      value,
      [
        "kind",
        "programRevisionId",
        "predecessorProgramRevisionId",
        "clientReleaseImageId",
        "acceptedSelector",
        "activationId",
        "querySources",
      ],
      ["stream", "clientLibraries"],
      field,
    );
    let stream:
      | { readonly streamId: string; readonly seq: number; readonly partialProjectionId?: string }
      | undefined;
    if (Object.hasOwn(row, "stream")) {
      const s = rec(row.stream, ["streamId", "seq"], ["partialProjectionId"], `${field}.stream`);
      stream = Object.freeze({
        streamId: str(s.streamId, `${field}.stream.streamId`),
        seq: uint(s.seq, `${field}.stream.seq`),
        ...partialProjection(s, `${field}.stream`),
      });
    }
    return Object.freeze({
      kind,
      programRevisionId: programRevisionId(row.programRevisionId, `${field}.programRevisionId`),
      predecessorProgramRevisionId:
        row.predecessorProgramRevisionId === null
          ? null
          : programRevisionId(
              row.predecessorProgramRevisionId,
              `${field}.predecessorProgramRevisionId`,
            ),
      clientReleaseImageId: releaseImageId(
        row.clientReleaseImageId,
        `${field}.clientReleaseImageId`,
      ),
      acceptedSelector: selector(row.acceptedSelector, `${field}.acceptedSelector`),
      activationId: activationId(row.activationId, `${field}.activationId`),
      querySources: querySources(row.querySources, `${field}.querySources`),
      ...(stream === undefined ? {} : { stream }),
      ...(row.clientLibraries === undefined
        ? {}
        : { clientLibraries: clientLibraries(row.clientLibraries, `${field}.clientLibraries`) }),
    });
  }
  if (kind === "server") {
    const row = rec(
      value,
      ["kind", "sourceReleaseImageId", "acceptedSelector"],
      ["program"],
      field,
    );
    let program: Extract<NfExchangeBindingV1, { readonly kind: "server" }>["program"];
    if (Object.hasOwn(row, "program")) {
      const m = rec(
        row.program,
        ["programRevisionId", "activationId", "querySources"],
        [],
        `${field}.program`,
      );
      program = Object.freeze({
        programRevisionId: programRevisionId(
          m.programRevisionId,
          `${field}.program.programRevisionId`,
        ),
        activationId: activationId(m.activationId, `${field}.program.activationId`),
        querySources: querySources(m.querySources, `${field}.program.querySources`),
      });
    }
    return Object.freeze({
      kind,
      sourceReleaseImageId: releaseImageId(
        row.sourceReleaseImageId,
        `${field}.sourceReleaseImageId`,
      ),
      acceptedSelector: selector(row.acceptedSelector, `${field}.acceptedSelector`),
      ...(program === undefined ? {} : { program }),
    });
  }
  return refuse("malformed", `${field}.kind`);
}

function ownCorrespondence(value: unknown, field: string): NfCorrespondenceV1 | null {
  if (value === null) return null;
  const hasPairs =
    typeof value === "object" && value !== null && Object.hasOwn(value, "catalogPairs");
  const hasResets =
    typeof value === "object" && value !== null && Object.hasOwn(value, "catalogResets");
  if (hasPairs !== hasResets) refuse("malformed", `${field}.catalogPairs`);
  const row = rec(
    value,
    ["previous", "next", "step", "breaks"],
    hasPairs
      ? ["catalogPairs", "catalogResets", "sitePairs", "batchRows"]
      : ["sitePairs", "batchRows"],
    field,
  );
  // More pairs than the matcher takes are no message an issuer writes.
  if (
    Array.isArray(row.sitePairs) &&
    row.sitePairs.length > AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.evidenceEdges
  )
    refuse("malformed", `${field}.sitePairs`);
  const sitePairs =
    row.sitePairs === undefined
      ? undefined
      : arr(row.sitePairs, `${field}.sitePairs`, (item, at) => {
          const pair = rec(item, ["previous", "next"], [], at);
          try {
            return Object.freeze({
              previous: validateAuthoredSiteRef(pair.previous),
              next: validateAuthoredSiteRef(pair.next),
            });
          } catch {
            return refuse("malformed", at);
          }
        });
  const batchRows = row.batchRows === undefined ? undefined : ownBatchRows(row.batchRows, field);
  const breaks = arr(row.breaks, `${field}.breaks`, (item, at) => {
    const scope =
      typeof item === "object" && item !== null
        ? (item as Record<string, unknown>).scope
        : undefined;
    if (scope === "module") {
      const r = rec(item, ["scope", "path", "name"], [], at);
      return Object.freeze({
        scope,
        path: str(r.path, `${at}.path`),
        name: str(r.name, `${at}.name`),
      });
    }
    if (scope === "component") {
      const r = rec(item, ["scope", "path", "component", "name"], [], at);
      return Object.freeze({
        scope,
        path: str(r.path, `${at}.path`),
        component: str(r.component, `${at}.component`),
        name: str(r.name, `${at}.name`),
      });
    }
    return refuse("malformed", `${at}.scope`);
  });
  let catalog: CatalogSourceCorrespondenceV1 | undefined;
  if (hasPairs) {
    try {
      catalog = ownCatalogSourceCorrespondenceV1({
        catalogPairs: row.catalogPairs,
        catalogResets: row.catalogResets,
      });
    } catch {
      refuse("malformed", `${field}.catalogPairs`);
    }
  }
  return Object.freeze({
    previous: b3(row.previous, `${field}.previous`) as NfRecordId,
    next: b3(row.next, `${field}.next`) as NfRecordId,
    step: oneOf(row.step, ["accepted", "candidate"] as const, `${field}.step`),
    breaks: Object.freeze(breaks),
    ...(catalog === undefined ? {} : catalog),
    ...(sitePairs === undefined ? {} : { sitePairs: Object.freeze(sitePairs) }),
    ...(batchRows === undefined ? {} : { batchRows }),
  });
}

/** The rows an issuer's NF operations removed and made: site refs, at most a roster's rows each. */
function ownBatchRows(value: unknown, field: string): NonNullable<NfCorrespondenceV1["batchRows"]> {
  const row = rec(value, ["removed", "made"], [], `${field}.batchRows`);
  const refs = (side: "removed" | "made") => {
    const at = `${field}.batchRows.${side}`;
    const items = row[side];
    if (Array.isArray(items) && items.length > AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.rosterRows)
      refuse("malformed", at);
    return Object.freeze(
      arr(items, at, (item, path) => {
        try {
          return validateAuthoredSiteRef(item);
        } catch {
          return refuse("malformed", path);
        }
      }),
    );
  };
  return Object.freeze({ removed: refs("removed"), made: refs("made") });
}

type Head = Pick<NfSuccessorV1, "abi" | "projection" | "basis" | "correspondence" | "binding">;

function ownHead(row: Record<string, unknown>): Head {
  if (row.abi !== NF_SUCCESSOR_ABI) refuse("unsupported-abi", "abi");
  return {
    abi: NF_SUCCESSOR_ABI,
    projection: oneOf(row.projection, ["client", "server"] as const, "projection"),
    basis: row.basis === null ? null : (b3(row.basis, "basis") as NfRecordId),
    correspondence: ownCorrespondence(row.correspondence, "correspondence"),
    binding: ownBinding(row.binding, "binding"),
  };
}

const MESSAGE_KEYS = [
  "abi",
  "projection",
  "basis",
  "record",
  "units",
  "correspondence",
  "binding",
] as const;

// ── Record delta ────────────────────────────────────────────────────────────
//
// Problem: an edit to one module changes one `units` row of the NF record, but the whole
// record traveled with every message: 3.4 KB at 8 modules, 56 KB at 162.
//
// Example: the host runs record A {units: [main u1, view u2], ...}; the target B differs only in
// `view u3`. The message carries `{set: {}, put: {units: [view u3]}, drop: {}}` and B's id. The
// host applies it to A, re-encodes the result and refuses it unless it hashes to B's id, so a
// delta applied to the wrong basis, or a wrong delta, never installs.

const RECORD_SCALARS = RECORD_KEYS.filter((field) => !Object.hasOwn(RECORD_ROW_KEYS, field));

type RecordFields = Readonly<Record<string, unknown>>;

/** `target` as its change from `basis` (both canonical records of one projection). */
export function nfRecordDeltaV1(basis: NfRecordV1, target: NfRecordV1): NfRecordDeltaV1 {
  return fieldDeltaV1(
    basis as unknown as RecordFields,
    target as unknown as RecordFields,
    RECORD_SCALARS,
    RECORD_ROW_KEYS,
  );
}

/** The record value `value` (a wire delta) makes of `basis`; validated by the caller's encode. */
function applyRecordDelta(basis: NfRecordV1, value: unknown): NfRecordV1 {
  const delta = rec(value, ["set", "put", "drop"], [], "record.delta");
  return applyFieldDeltaV1(
    basis as unknown as RecordFields,
    { set: delta.set, put: delta.put, drop: delta.drop },
    RECORD_SCALARS,
    RECORD_ROW_KEYS,
    "record.delta",
  ) as unknown as NfRecordV1;
}

// ── Codecs ──────────────────────────────────────────────────────────────────

const UTF8 = new TextEncoder();

/**
 * Canonical JSON bytes of the message. The retained record and unit bytes are spliced in as they are
 * (they are canonical JSON already), so the content is not re-encoded. The head is validated; the
 * content is the issuer's own and is not decoded here.
 */
function isBytes(value: unknown): value is Uint8Array {
  return (
    value instanceof Uint8Array || Object.prototype.toString.call(value) === "[object Uint8Array]"
  );
}

export function encodeNfSuccessorV1(parts: NfSuccessorPartsV1): Uint8Array {
  let head: Head;
  let recordId: string;
  let delta: string | undefined;
  let recordParts: readonly (readonly [string, Uint8Array])[] = [];
  let units: NfSuccessorPartsV1["units"];
  try {
    head = ownHead(parts as unknown as Record<string, unknown>);
    recordId = b3(parts.record.id, "record.id");
    if ("delta" in parts.record) {
      if (head.basis === null) refuse("malformed", "record.delta");
      delta = canonicalJsonText(parts.record.delta);
    } else if (!isBytes(parts.record.bytes)) {
      // Retained bytes may come from another realm (a jsdom page's encoder); they are only copied.
      refuse("malformed", "record.bytes");
    } else {
      recordParts = sortedBy([...parts.record.parts], ([id]) => [id]);
      recordParts.forEach(([id, bytes], index) => {
        b3(id, `record.parts[${index}].id`);
        if (!isBytes(bytes)) refuse("malformed", `record.parts[${index}].bytes`);
      });
    }
    units = sortedBy(parts.units, (unit) => [unit.id]);
    units.forEach((unit, index) => {
      b3(unit.id, `units[${index}].id`);
      if ("delta" in unit) b3(unit.basis, `units[${index}].basis`);
      else if (!isBytes(unit.bytes)) refuse("malformed", `units[${index}].bytes`);
    });
    ordered(units, (unit) => [unit.id], "units");
  } catch (error) {
    if (error instanceof NfUnitError) throw error;
    return refuse("malformed", "message");
  }
  if (head.correspondence !== null && head.correspondence.next !== parts.record.id)
    refuse("malformed", "correspondence.next");
  const chunks: Uint8Array[] = [];
  const text = (value: string): void => void chunks.push(UTF8.encode(value));
  text(`{"abi":${canonicalJsonText(head.abi)},"basis":${canonicalJsonText(head.basis)},`);
  text(
    `"binding":${canonicalJsonText(head.binding)},"correspondence":${canonicalJsonText(head.correspondence)},`,
  );
  text(`"projection":${canonicalJsonText(head.projection)},"record":{`);
  if (delta !== undefined) text(`"delta":${delta},"id":${canonicalJsonText(recordId)}}`);
  else {
    text(`"bytes":`);
    chunks.push((parts.record as { readonly bytes: Uint8Array }).bytes);
    text(`,"id":${canonicalJsonText(recordId)},"parts":[`);
    recordParts.forEach(([id, bytes], index) => {
      text(`${index > 0 ? "," : ""}{"bytes":`);
      chunks.push(bytes);
      text(`,"id":${canonicalJsonText(id)}}`);
    });
    text("]}");
  }
  text(`,"units":[`);
  units.forEach((unit, index) => {
    if (index > 0) text(",");
    if ("delta" in unit)
      text(`{"basis":${canonicalJsonText(unit.basis)},"delta":${canonicalJsonText(unit.delta)}`);
    else {
      text(`{"bytes":`);
      chunks.push(unit.bytes);
    }
    text(`,"id":${canonicalJsonText(unit.id)}}`);
  });
  text("]}");
  const output = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

/**
 * Decode bytes, JSON text or a parsed message. Decodes the record and every carried unit (module NF
 * included) once. Checks that each unit is on the record's roster at its own path, that projections
 * agree, and that `correspondence.next` is the carried record.
 *
 * A record delta is applied to `basisRecord(basis)`, the record this host holds at the message's
 * basis id; the result must hash to the record id in either verify mode. Without that record a
 * delta refuses `malformed` at `record.delta`.
 *
 * A unit delta is applied to `basisUnit(units[i].basis)`, a unit this host holds; without it the
 * delta refuses `malformed` at `units[i].basis`. Under `verify: "stored"` the result is
 * re-encoded and checked against the unit's id.
 */
export function decodeNfSuccessorV1(
  input: Uint8Array | string | object,
  options: NfDecodeOptionsV1,
  basisRecord?: (id: NfRecordId) => NfRecordV1 | undefined,
  basisUnit?: (id: NfUnitId) => DecodedNfUnitV1 | undefined,
): DecodedNfSuccessorV1 {
  const value = parseInput(input, options, "message");
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const abi = (value as Record<string, unknown>).abi;
    if (typeof abi === "string" && abi !== NF_SUCCESSOR_ABI) refuse("unsupported-abi", "abi");
  }
  const row = rec(value, MESSAGE_KEYS, [], "message");
  const head = ownHead(row);

  const recordRow = rec(row.record, ["id"], ["bytes", "delta", "parts"], "record");
  const recordId = b3(recordRow.id, "record.id") as NfRecordId;
  let record: NfRecordV1;
  if (Object.hasOwn(recordRow, "delta")) {
    if (Object.hasOwn(recordRow, "bytes") || Object.hasOwn(recordRow, "parts"))
      refuse("malformed", "record.bytes");
    const basis = head.basis === null ? undefined : basisRecord?.(head.basis);
    // A lookup that misses names a basis this host does not run.
    if (basis === undefined)
      refuse(
        "malformed",
        head.basis !== null && basisRecord !== undefined ? "basis" : "record.delta",
      );
    const rebuilt = rebuiltNfRecordBytesV1(
      applyRecordDelta(basis, recordRow.delta),
      basis,
      "record.delta",
    );
    if (nfRecordIdOf(rebuilt.bytes) !== recordId) refuse("id-mismatch", "record.delta");
    record = rebuilt.record;
  } else {
    if (!Object.hasOwn(recordRow, "bytes") || !Object.hasOwn(recordRow, "parts"))
      refuse("malformed", "record.bytes");
    // The stored root and its parts; under `verify: "stored"` each part is hashed against its id.
    const carried = new Map<string, unknown>();
    ordered(
      arr(recordRow.parts, "record.parts", (item, at) => {
        const part = rec(item, ["bytes", "id"], [], at);
        const id = b3(part.id, `${at}.id`);
        carried.set(id, part.bytes);
        return id;
      }),
      (id) => [id],
      "record.parts",
    );
    const read = new Set<string>();
    record = decodeNfRecordRootValueV1(
      recordRow.bytes,
      options,
      (id) => {
        const part = carried.get(id);
        if (part === undefined || typeof part !== "object" || part === null)
          return refuse("malformed", "record.parts");
        read.add(id);
        return part;
      },
      "record.bytes",
    );
    if (read.size !== carried.size) refuse("malformed", "record.parts");
    if (
      options.verify === "stored" &&
      nfRecordIdOf(canonicalJsonBytes(recordRow.bytes)) !== recordId
    ) {
      refuse("id-mismatch", "record.id");
    }
  }
  if (record.projection !== head.projection) refuse("malformed", "record.bytes.projection");
  if (head.correspondence !== null && head.correspondence.next !== recordId)
    refuse("malformed", "correspondence.next");

  const rosterPath = new Map<string, string>(record.units.map((unit) => [unit.unitId, unit.path]));
  const units = ordered(
    arr(row.units, "units", (item, at) => {
      const delta = typeof item === "object" && item !== null && Object.hasOwn(item, "delta");
      const unitRow = rec(item, delta ? ["id", "basis", "delta"] : ["id", "bytes"], [], at);
      const id = b3(unitRow.id, `${at}.id`) as NfUnitId;
      let decoded: DecodedNfUnitV1;
      if (delta) {
        const basis = basisUnit?.(b3(unitRow.basis, `${at}.basis`) as NfUnitId);
        if (basis === undefined) refuse("malformed", `${at}.basis`);
        decoded = applyNfUnitDeltaV1(basis, unitRow.delta, `${at}.delta`);
        if (
          options.verify === "stored" &&
          nfUnitIdOf(encodeNfUnitV1(decoded.unit, decoded.node)) !== id
        ) {
          refuse("id-mismatch", `${at}.id`);
        }
      } else {
        decoded = decodeUnitValue(unitRow.bytes);
        if (options.verify === "stored" && nfUnitIdOf(canonicalJsonBytes(unitRow.bytes)) !== id) {
          refuse("id-mismatch", `${at}.id`);
        }
      }
      if (rosterPath.get(id) !== decoded.unit.path) refuse("malformed", `${at}.id`);
      if (decoded.unit.projection !== head.projection)
        refuse("malformed", `${at}.bytes.projection`);
      return Object.freeze({ id, unit: decoded.unit, node: decoded.node });
    }),
    (unit) => [unit.id],
    "units",
  );

  return Object.freeze({
    ...head,
    record: Object.freeze({ id: recordId, value: record }),
    units,
  });
}
