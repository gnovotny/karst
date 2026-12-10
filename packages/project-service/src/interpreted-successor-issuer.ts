/**
 * Interpreted successor issuer. Every exchange that delivers
 * interpreted code to a host (application release, application preview, program client) sends one
 * `NfSuccessorV1`: the target NF record, the units the host's basis record lacks, the
 * state-correspondence evidence and the exchange binding.
 *
 * Problem: a host already holds the units of the record it runs. Re-sending them costs bytes and
 * a decode per unit, and state may carry only along an authored transition.
 *
 * Example: the host runs record A {main: u1, view: u2}; the target B is {main: u1, view: u3}.
 * The message carries u3 only, and B's record (an application page receives its delta from A). Evidence is present only when A is the authoring
 * predecessor of B; for any other basis the host takes the coded reset. An application page receives
 * u3 as its delta from u2 when B's issued record carries that delta against A.
 *
 * An issued record is data: ids, canonical bytes, its roster (projection and unit refs), and the
 * record and client unit deltas the authoring side computed against the previous release's record
 * (`issuedRecordOfPreparedV1`). Issuing decodes no record or unit; a page on another basis
 * receives the whole record and whole unit bytes.
 *
 * Basis lookup: the issuer's memory first (retained records), then the durable client
 * publications the caller names (`projectClientNfData`), else none: `basis: null`, every unit,
 * no evidence. The message is written from the retained canonical bytes (no re-encode,
 * `encodeNfSuccessorV1`). Durable bytes are verified against their ids once when read;
 * issuer memory, and publication files built from it, are trusted.
 *
 * Memory: a retained record stays only while a lease holds it (`retain` returns its release).
 * Callers lease what live or pending records need: an accepted release while the gateway keeps
 * it, a preview for its lifetime, a program mount's issued records while the activation lives.
 */
import { canonicalJsonBytes } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import type { PreparedNfRecord, NfPreparedUnit } from "@karst/nf-interpreter";
import {
  applyNfUnitDeltaV1,
  decodeNfRecordV1,
  encodeNfSuccessorV1,
  NfUnitError,
  nfRecordDeltaV1,
  nfUnitBytesV1,
  nfUnitDeltaV1,
  nfUnitDiagnostic,
  type NfCorrespondenceV1,
  type NfExchangeBindingV1,
  type NfRecordDeltaV1,
  type NfRecordV1,
  type NfSuccessorPartsV1,
  type NfUnitDeltaV1,
} from "@karst/nf-core";
import {
  type AuthoredSiteBatchRowsV1,
  type AuthoredSiteOperationPairV1,
  type CatalogSourceCorrespondenceV1,
  type InterpreterDeclarationBreakV1,
  type NfRecordId,
  type NfUnitId,
} from "@karst/atlas";

import { InterpretedClosureMissingError } from "@karst/app-host/publication";

import type { BoundProjectPublication } from "./publication-store.js";
import { projectClientNfData } from "./publication-reader.js";

type IssuedUnitDeltaV1 = { readonly basis: NfUnitId; readonly delta: NfUnitDeltaV1 };

/** Client unit deltas from one basis record: each new client unit from the basis unit of its path. */
export interface IssuedUnitDeltasV1 {
  readonly basis: NfRecordId;
  readonly units: ReadonlyMap<NfUnitId, IssuedUnitDeltaV1>;
}

/** What issuing reads of an NF record: its projection and its units by path. */
export type IssuedRosterV1 = Pick<NfRecordV1, "projection" | "units">;

/** An NF record the issuer can send: ids and canonical bytes, with no decoded value. */
export interface IssuedRecordV1 {
  readonly id: NfRecordId;
  readonly roster: IssuedRosterV1;
  /** The record's stored root bytes. */
  readonly recordBytes: Uint8Array;
  /** The host-binding parts the root names, by content id. */
  readonly recordParts: ReadonlyMap<`b3:${string}`, Uint8Array>;
  /** Roster units' bytes: a `Map` (plain data), or a published record's verifying reader. */
  readonly units: Pick<ReadonlyMap<NfUnitId, Uint8Array>, "get">;
  /** Roster units' module ids, when built here; a published record's are in its unit bytes. */
  readonly moduleIds?: ReadonlyMap<NfUnitId, string>;
  /** Deltas against the previous release's record, when the authoring side held its units. */
  readonly unitDeltas?: IssuedUnitDeltasV1;
  /** The record's delta from the previous release's record, when smaller than the whole record. */
  readonly recordDelta?: { readonly basis: NfRecordId; readonly delta: NfRecordDeltaV1 };
}

/** The record a host runs. */
export interface InterpretedBasisV1 {
  readonly id: NfRecordId;
  readonly roster: IssuedRosterV1;
}

/** The roster of a decoded record, sharing its unit refs. */
export function issuedRosterOfV1(record: NfRecordV1): IssuedRosterV1 {
  return Object.freeze({ projection: record.projection, units: record.units });
}

/**
 * The authoring transition into an NF record: the record it was authored against and the
 * declarations that change explicitly broke (empty when it broke none).
 */
export interface InterpretedTransitionV1 {
  readonly predecessor: NfRecordId;
  readonly step: "accepted" | "candidate";
  readonly breaks: readonly InterpreterDeclarationBreakV1[];
  readonly catalog?: Pick<CatalogSourceCorrespondenceV1, "catalogPairs" | "catalogResets">;
  /** Rows the transition's NF operations kept (`AuthoredSiteOperationPairV1`). */
  readonly sitePairs?: readonly AuthoredSiteOperationPairV1[];
  /** Rows the transition's NF operations removed or made (`authoredSiteBatchRowsV1`). */
  readonly batchRows?: AuthoredSiteBatchRowsV1;
}

export interface IssuedInterpretedSuccessorV1 {
  /** Canonical `nf-successor/6` bytes. */
  readonly bytes: Uint8Array;
  /** The basis the message was computed against; null when none was found. */
  readonly basis: NfRecordId | null;
  /** The units the message carries, in roster order. */
  readonly units: readonly NfUnitId[];
  readonly correspondence: NfCorrespondenceV1 | null;
}

/**
 * The sendable form of one cold preparation: its record and unit bytes, by reference. With
 * `previous`, the record pages run (the previous release, or a preview's saved record), it also
 * carries each new client unit as its delta from `previous`'s unit of the same path when the delta
 * is smaller than the unit. Each delta is applied here as the page will apply it; one whose result
 * does not encode to the unit's bytes is left out, so the page receives those bytes instead: a
 * delta that builds another unit is never sent.
 */
export function issuedRecordOfPreparedV1(
  prepared: PreparedNfRecord,
  previous?: PreparedNfRecord,
): IssuedRecordV1 & { readonly units: ReadonlyMap<NfUnitId, Uint8Array> } {
  const units = new Map<NfUnitId, Uint8Array>();
  const moduleIds = new Map<NfUnitId, string>();
  for (const unit of prepared.units.values()) {
    units.set(unit.id, unit.bytes);
    moduleIds.set(unit.id, unit.unit.moduleId);
  }
  const sameProjection =
    previous !== undefined && previous.record.projection === prepared.record.projection;
  const deltas = sameProjection ? unitDeltasOf(prepared, previous) : undefined;
  const recordDelta = sameProjection ? recordDeltaOf(prepared, previous) : undefined;
  return Object.freeze({
    id: prepared.id,
    roster: issuedRosterOfV1(prepared.record),
    recordBytes: prepared.recordBytes,
    recordParts: prepared.recordParts,
    units,
    moduleIds,
    ...(deltas === undefined || deltas.size === 0
      ? {}
      : { unitDeltas: Object.freeze({ basis: previous!.id, units: deltas }) }),
    ...(recordDelta === undefined
      ? {}
      : { recordDelta: Object.freeze({ basis: previous!.id, delta: recordDelta }) }),
  });
}

/**
 * The record's delta from `previous`'s when smaller than its root and parts together; empty when
 * the record is unchanged (a server-only edit), so pages on it receive no record bytes. A record
 * delta carries no `commit` or `attachmentHooks`, so a change of either sends the whole record.
 */
function recordDeltaOf(prepared: PreparedNfRecord, previous: PreparedNfRecord) {
  if (
    prepared.record.commit !== previous.record.commit ||
    prepared.record.attachmentHooks !== previous.record.attachmentHooks
  )
    return undefined;
  const delta = nfRecordDeltaV1(previous.record, prepared.record);
  let whole = prepared.recordBytes.byteLength;
  for (const part of prepared.recordParts.values()) whole += part.byteLength;
  return canonicalJsonBytes(delta).byteLength < whole ? delta : undefined;
}

function unitDeltasOf(
  prepared: PreparedNfRecord,
  previous: PreparedNfRecord,
): Map<NfUnitId, IssuedUnitDeltaV1> {
  const held = new Set<string>(previous.record.units.map((row) => row.unitId));
  const deltas = new Map<NfUnitId, IssuedUnitDeltaV1>();
  for (const to of prepared.units.values()) {
    if (held.has(to.id) || deltas.has(to.id) || to.unit.projection !== "client") continue;
    const from: NfPreparedUnit | undefined = previous.units.get(to.unit.path);
    if (from === undefined) continue;
    const delta = nfUnitDeltaV1(from, to);
    if (canonicalJsonBytes(delta).byteLength >= to.bytes.byteLength) continue;
    const applied = applyNfUnitDeltaV1(from, delta, `unit ${to.id}`);
    // The target bytes were checked when encoded; equal bytes need no second check.
    const bytes = nfUnitBytesV1(applied.unit, applied.node);
    if (
      bytes.byteLength !== to.bytes.byteLength ||
      bytes.some((byte, index) => byte !== to.bytes[index])
    ) {
      workCount("project-service.interpreted-successor.unit-delta-mismatches", 1);
      continue;
    }
    deltas.set(to.id, Object.freeze({ basis: from.id, delta }));
  }
  return deltas;
}

function corrupt(field: string): never {
  throw new NfUnitError(nfUnitDiagnostic("id-mismatch", field));
}

function publishedRecord(
  publication: BoundProjectPublication,
  id: string,
):
  | {
      readonly basis: InterpretedBasisV1;
      readonly bytes: Uint8Array;
      readonly parts: ReadonlyMap<`b3:${string}`, Uint8Array>;
    }
  | undefined {
  const data = projectClientNfData(publication, id, "record");
  if (data === undefined) return undefined;
  // A unit published at its own id is not a record: the record domain separates the two ids.
  if (data.kind === "unit") return undefined;
  if (data.kind !== "record") corrupt("record");
  // Each host-binding part the root names is published beside it; one the publication lacks
  // refuses KST_HISTORY_INTEGRITY_FAILED naming it.
  const parts = new Map<`b3:${string}`, Uint8Array>();
  const record = decodeNfRecordV1(data.bytes, { verify: "stored" }, (partId) => {
    const part = projectClientNfData(publication, partId, "part");
    if (part === undefined) throw new InterpretedClosureMissingError(id, partId);
    if (part.kind !== "part") corrupt(`record part ${partId}`);
    parts.set(partId, part.bytes);
    return part.bytes;
  });
  return {
    basis: Object.freeze({ id: id as NfRecordId, roster: issuedRosterOfV1(record) }),
    bytes: data.bytes,
    parts,
  };
}

/** The NF record published at `id`'s client data URL, verified against `id`; else undefined. */
function publishedInterpretedRecordV1(
  publication: BoundProjectPublication,
  id: string,
): InterpretedBasisV1 | undefined {
  return publishedRecord(publication, id)?.basis;
}

/**
 * A published NF record: the record at once, each unit's bytes read and verified when it is sent.
 * A roster unit the publication lacks refuses KST_HISTORY_INTEGRITY_FAILED naming it, as a missing record part does.
 */
export function publishedIssuedRecordV1(
  publication: BoundProjectPublication,
  id: string,
): IssuedRecordV1 | undefined {
  const published = publishedRecord(publication, id);
  if (published === undefined) return undefined;
  return Object.freeze({
    id: published.basis.id,
    roster: published.basis.roster,
    recordBytes: published.bytes,
    recordParts: published.parts,
    units: Object.freeze({
      get: (unitId: NfUnitId) => {
        const data = projectClientNfData(publication, unitId, "unit");
        if (data === undefined) throw new InterpretedClosureMissingError(id, unitId);
        if (data.kind !== "unit") corrupt(`unit ${unitId}`);
        return data.bytes;
      },
    }),
  });
}

/** The target's units the basis record does not list, in roster order, with their bytes. */
function missingInterpretedUnitsV1(
  target: IssuedRecordV1,
  basis: IssuedRosterV1 | null,
): readonly { readonly id: NfUnitId; readonly bytes: Uint8Array }[] {
  const held = new Set<string>(basis?.units.map((row) => row.unitId) ?? []);
  const missing: { readonly id: NfUnitId; readonly bytes: Uint8Array }[] = [];
  const sent = new Set<string>();
  for (const row of target.roster.units) {
    if (held.has(row.unitId) || sent.has(row.unitId)) continue;
    const bytes = target.units.get(row.unitId);
    if (bytes === undefined)
      throw new TypeError(`NF record ${target.id} lacks the bytes of unit ${row.unitId}`);
    sent.add(row.unitId);
    missing.push(Object.freeze({ id: row.unitId, bytes }));
  }
  return Object.freeze(missing);
}

/**
 * Evidence only when the host's basis is the target's authoring predecessor, or is the
 * target itself: a host that already runs the target moves to the same record, so the identity
 * step carries every state (no pins, no breaks) whatever transition authored the target.
 */
function interpretedCorrespondenceV1(
  target: NfRecordId,
  basis: NfRecordId | null,
  transition: InterpretedTransitionV1 | null | undefined,
): NfCorrespondenceV1 | null {
  if (basis !== null && basis === target) {
    return Object.freeze({
      previous: basis,
      next: target,
      step: "accepted" as const,
      breaks: Object.freeze([]),
    });
  }
  if (
    basis === null ||
    transition === null ||
    transition === undefined ||
    transition.predecessor !== basis
  )
    return null;
  return Object.freeze({
    previous: basis,
    next: target,
    step: transition.step,
    breaks: transition.breaks,
    ...(transition.sitePairs === undefined ? {} : { sitePairs: transition.sitePairs }),
    ...(transition.batchRows === undefined ? {} : { batchRows: transition.batchRows }),
    ...(transition.catalog === undefined
      ? {}
      : {
          catalogPairs: transition.catalog.catalogPairs,
          catalogResets: transition.catalog.catalogResets,
        }),
  });
}

/**
 * The target record as the message carries it: for an application exchange whose basis is the
 * record the target's delta was computed against, that delta; else its retained bytes.
 * Application pages hold their running record to apply a delta to; program and server hosts
 * receive the whole record.
 */
function recordPart(
  target: IssuedRecordV1,
  basis: InterpretedBasisV1 | null,
  binding: NfExchangeBindingV1,
): NfSuccessorPartsV1["record"] {
  if (
    basis !== null &&
    (binding.kind === "release" || binding.kind === "preview") &&
    target.recordDelta?.basis === basis.id
  )
    return { id: target.id, delta: target.recordDelta.delta };
  return { id: target.id, bytes: target.recordBytes, parts: target.recordParts };
}

/**
 * A missing unit as an application page receives it: the target's precomputed delta when the page
 * runs the record the delta was computed against, else the unit's bytes.
 */
function unitPart(
  deltas: IssuedUnitDeltasV1["units"],
  missing: { readonly id: NfUnitId; readonly bytes: Uint8Array },
): NfSuccessorPartsV1["units"][number] {
  const carried = deltas.get(missing.id);
  if (carried === undefined) return missing;
  workCount("project-service.interpreted-successor.unit-deltas", 1);
  return Object.freeze({ id: missing.id, basis: carried.basis, delta: carried.delta });
}

/** Issue one successor message for `target` against the host's `basis`. */
export function issueInterpretedSuccessorV1(input: {
  readonly target: IssuedRecordV1;
  readonly basis: InterpretedBasisV1 | null;
  readonly transition?: InterpretedTransitionV1 | null;
  readonly binding: NfExchangeBindingV1;
}): IssuedInterpretedSuccessorV1 {
  const { target } = input;
  // A record of the other projection is no basis for this one.
  const basis =
    input.basis !== null && input.basis.roster.projection === target.roster.projection
      ? input.basis
      : null;
  const units = missingInterpretedUnitsV1(target, basis?.roster ?? null);
  const correspondence = interpretedCorrespondenceV1(
    target.id,
    basis?.id ?? null,
    input.transition,
  );
  // Application pages hold the basis units to apply a unit delta to.
  const applicationExchange = input.binding.kind === "release" || input.binding.kind === "preview";
  const deltas =
    basis !== null && applicationExchange && target.unitDeltas?.basis === basis.id
      ? target.unitDeltas.units
      : undefined;
  const bytes = encodeNfSuccessorV1({
    abi: "nf-successor/6",
    projection: target.roster.projection,
    basis: basis?.id ?? null,
    record: recordPart(target, basis, input.binding),
    units: deltas === undefined ? units : units.map((unit) => unitPart(deltas, unit)),
    correspondence,
    binding: input.binding,
  });
  workCount("project-service.interpreted-successor.units", units.length);
  workCount("project-service.interpreted-successor.bytes", bytes.byteLength);
  return Object.freeze({
    bytes,
    basis: basis?.id ?? null,
    units: Object.freeze(units.map((unit) => unit.id)),
    correspondence,
  });
}

/** NF records held in memory by lease, with the authoring transition into each. */
export interface IssuedRecordRetentionV1 {
  /**
   * Hold `issued` (and `transition`, the authoring step into it) until the returned release runs.
   * Leases count; a later lease with a transition replaces the retained one.
   */
  retain(issued: IssuedRecordV1, transition?: InterpretedTransitionV1): () => void;
  record(id: string): IssuedRecordV1 | undefined;
  transition(id: string): InterpretedTransitionV1 | undefined;
  /** Memory first, then each publication's client data, else null. */
  resolveBasis(
    id: string | null,
    publications: Iterable<BoundProjectPublication>,
  ): InterpretedBasisV1 | null;
  /** Retained record count, for bounds and tests. */
  readonly size: number;
}

export function createIssuedRecordRetentionV1(): IssuedRecordRetentionV1 {
  const held = new Map<
    string,
    {
      issued: IssuedRecordV1;
      transition: InterpretedTransitionV1 | undefined;
      leases: number;
    }
  >();
  return {
    retain(issued, transition) {
      const entry = held.get(issued.id);
      if (entry === undefined) held.set(issued.id, { issued, transition, leases: 1 });
      else {
        entry.leases += 1;
        if (transition !== undefined) entry.transition = transition;
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const current = held.get(issued.id);
        if (current === undefined) return;
        current.leases -= 1;
        if (current.leases === 0) held.delete(issued.id);
      };
    },
    record: (id) => held.get(id)?.issued,
    transition: (id) => held.get(id)?.transition,
    resolveBasis(id, publications) {
      if (id === null) return null;
      const retained = held.get(id)?.issued;
      if (retained !== undefined)
        return Object.freeze({ id: retained.id, roster: retained.roster });
      for (const publication of publications) {
        const published = publishedInterpretedRecordV1(publication, id);
        if (published !== undefined) return published;
      }
      return null;
    },
    get size() {
      return held.size;
    },
  };
}
