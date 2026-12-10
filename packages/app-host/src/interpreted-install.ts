/**
 * Host-child side of the interpreted server install. The server image names its interpreted code by the record id
 * (`VersionArtifact.serverRecordId`); the record and its units arrive beside the image, in
 * the server successor message (`NfSuccessorV1`) or from the in-process issuer. The host
 * child decodes the message head and record once, checks the message's `basis` against the record
 * it runs, checks that the received plus retained units cover the record, and retains the unit
 * values by id. It never links, re-encodes or re-hashes them: a unit's module NF
 * is decoded once, by the Worker that installs it.
 */
import {
  decodeNfRecordV1,
  decodeNfSuccessorV1,
  encodeNfSuccessorV1,
  NfUnitError,
  nfUnitDiagnostic,
  type NfExchangeBindingV1,
  type NfRecordV1,
  type NfServerQueryRowV1,
  type NfServerRouteRowV1,
} from "@karst/nf-core";
import { nfUnitIdOf, type NfRecordId, type NfUnitId, type ReleaseImageId } from "@karst/atlas";
import { canonicalJsonBytes } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";

import type { RouteEntry } from "./artifact.js";

// ── Diagnostics ─────────────────────────────────────────────────────────────

/** Which successor's predecessor did not match: application server delivery or a program activation. */
export type InterpretedPredecessorMismatchReason = "application" | "program";

/**
 * KST_SERVER_SUCCESSOR_BASIS_MISMATCH: the successor message was computed against a record (`basis`) that is not the record the
 * host runs. Nothing is installed or activated. `runningRecordId` names the host's actual record
 * (null when it runs none), so the issuer can resend against it.
 */
export class InterpretedPredecessorMismatchError extends Error {
  readonly code = "KST_SERVER_SUCCESSOR_BASIS_MISMATCH" as const;
  readonly fault = "system" as const;
  readonly reason: InterpretedPredecessorMismatchReason;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly reason: InterpretedPredecessorMismatchReason;
      readonly basis: string | null;
      readonly runningRecordId: string | null;
    };
  };

  constructor(
    reason: InterpretedPredecessorMismatchReason,
    basis: string | null,
    runningRecordId: string | null,
  ) {
    super(
      `KST_SERVER_SUCCESSOR_BASIS_MISMATCH: server successor basis ${basis ?? "null"} is not the host's running record ${runningRecordId ?? "null"}`,
    );
    this.name = "InterpretedPredecessorMismatchError";
    this.reason = reason;
    this.repair = { id: "report-system-fault", params: { reason, basis, runningRecordId } };
  }
}

/**
 * KST_HISTORY_INTEGRITY_FAILED `missing-closure`: the image names a record whose record or units the host does not hold
 * and no delivery supplied. Nothing is recompiled; `recordId` and `unitId` name the gap.
 */
export class InterpretedClosureMissingError extends Error {
  readonly code = "KST_HISTORY_INTEGRITY_FAILED" as const;
  readonly fault = "system" as const;
  readonly reason = "missing-closure" as const;
  readonly recordId: string;
  readonly unitId: string | null;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly component: "accepted-history-integrity";
      readonly reason: "missing-closure";
      /** The missing unit, else the missing record. */
      readonly artifactId: string;
    };
  };

  constructor(recordId: string, unitId: string | null) {
    super(
      unitId === null
        ? `KST_HISTORY_INTEGRITY_FAILED: interpreted server record ${recordId} is not held by this host or its issuer`
        : `KST_HISTORY_INTEGRITY_FAILED: interpreted server record ${recordId} names unit ${unitId}, which this host does not hold`,
    );
    this.name = "InterpretedClosureMissingError";
    this.recordId = recordId;
    this.unitId = unitId;
    this.repair = Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({
        component: "accepted-history-integrity",
        reason: "missing-closure",
        artifactId: unitId ?? recordId,
      }),
    });
  }
}

/**
 * Why a publication started a new interpreted server generation instead of updating the running
 * interpreter instance in place.
 */
export type InterpretedStateResetReason =
  /** Calls on the predecessor did not drain within the target's activation deadline, or a relaxed HTTP response body still streams on it (row 4). */
  | "drain-timeout"
  /** A target module is not a root file of the target project (row 3). */
  | "modules-changed"
  /** A module-level statement that is not a declaration changed (row 3). */
  | "module-statement-changed"
  /** A class declaration changed, was added or removed, or reads a changed value at minting (row 3). */
  | "class-changed"
  /** A load-time write to kept module state would not replay in place (row 3). */
  | "module-state-written"
  /** The external roster, execution profile, a host binding or an installed host value changed (row 3). */
  | "roster-changed"
  /** The running or target record has a strict module: strict records have no updater. */
  | "strict-record"
  /** The predecessor generation stopped serving between preparation and apply (row 5). */
  | "alias-rebind-failed"
  /** A call was still running on the instance when the update would apply (host invariant). */
  | "invocation-in-flight"
  /** The image was materialized for warming or a pin policy, which never updates in place. */
  | "warmed-generation"
  /** The image's UI cannot share the predecessor's Worker (no Router runtime, or its install bound). */
  | "generation-recycled"
  /** The ESM server execution (`sei1`) changed, so a new Worker serves it (row 8). */
  | "execution-image-changed"
  /** The project environment changed and a new Worker serves the image with the new values. */
  | "environment-changed";

/**
 * KST_SERVER_STATE_RESET: the publication started a new Worker generation for the interpreted server record, so
 * its module state starts fresh. Durable data is unaffected. Carried by the executor disposition
 * and the host activation receipt; not a refusal.
 */
export interface InterpretedStateReset {
  readonly code: "KST_SERVER_STATE_RESET";
  readonly fault: "system";
  readonly reason: InterpretedStateResetReason;
  readonly message: string;
  readonly repair: {
    readonly id: "accept-server-state-reset";
    readonly params: {
      readonly reason: InterpretedStateResetReason;
      readonly previousRecordId: string;
      readonly nextRecordId: string;
      readonly detail: string;
    };
  };
}

export function interpretedStateReset(
  reason: InterpretedStateResetReason,
  previousRecordId: string,
  nextRecordId: string,
  detail: string,
): InterpretedStateReset {
  return Object.freeze({
    code: "KST_SERVER_STATE_RESET",
    fault: "system",
    reason,
    message: `KST_SERVER_STATE_RESET: interpreted server state reset (${reason}): ${detail}`,
    repair: Object.freeze({
      id: "accept-server-state-reset",
      params: Object.freeze({ reason, previousRecordId, nextRecordId, detail }),
    }),
  });
}

/**
 * The request authority of each interpreted route of `interpreted`, by route id: the canonical text of
 * the fields a request is admitted under. A call admitted under one record runs on another only
 * when that record names the same route with the same authority.
 */
export function interpretedRouteAuthorityOf(
  interpreted: InterpretedServerRecord,
): ReadonlyMap<string, string> {
  const authority = new Map<string, string>();
  for (const value of interpreted.units) {
    for (const row of (value as UnitServerRows).server?.routes ?? []) {
      authority.set(
        row.handler.id,
        JSON.stringify([
          row.capabilityImports ?? [],
          row.tableImports ?? [],
          row.drizzleOperatorImports ?? [],
          row.envelope.effects,
        ]),
      );
    }
  }
  return authority;
}

/** True when a unit of `interpreted` is a strict module (no in-place update). */
export function interpretedRecordHasStrictModule(interpreted: InterpretedServerRecord): boolean {
  return interpreted.units.some(
    (value) => (value as { readonly profile?: unknown }).profile === "strict",
  );
}

/**
 * The refusal an HTTP request meets when the host matched it under an interpreted entry whose
 * authority (capability imports and effects) the running record no longer serves: an in-place
 * update replaced the handler between the match and the call (KST_HTTP_HANDLER_SUPERSEDED). Nothing ran; a retry
 * matches the current table.
 */
export function staleInterpretedHttpEntryError(method: string, path: string): Error {
  return Object.assign(
    new Error(
      `KST_HTTP_HANDLER_SUPERSEDED: HTTP entry ${method} ${path} was superseded by an in-place update before it ran`,
    ),
    {
      code: "KST_HTTP_HANDLER_SUPERSEDED" as const,
      fault: "system" as const,
      repair: Object.freeze({ id: "retry-http-request", params: Object.freeze({ method, path }) }),
    },
  );
}

/**
 * The refusal a call meets when it was admitted under an interpreted route the running record no
 * longer serves with the same authority: the code a stale client meets after a flip (KST_SERVER_OPERATION_IDENTITY_REFUSED
 * `unknown-server-reference`). Nothing ran.
 */
export function staleInterpretedRouteError(routeId: string): Error {
  return Object.assign(
    new Error(
      `KST_SERVER_OPERATION_IDENTITY_REFUSED: server-operation invocation refused before acceptance: unknown-server-reference (${routeId})`,
    ),
    {
      code: "KST_SERVER_OPERATION_IDENTITY_REFUSED" as const,
      fault: "user" as const,
      reason: "unknown-server-reference" as const,
      repair: Object.freeze({
        id: "use-opaque-operation-ref",
        params: Object.freeze({
          reason: "unknown-server-reference",
          path: Object.freeze(["serverReferenceId"]),
        }),
      }),
    },
  );
}

/**
 * KST_EXECUTION_UNIT_UNDECODABLE decode refusal of a server successor message (undecodable). The diagnostic's
 * fields are also on the error itself, as on every other host refusal.
 */
function undecodable(field: string, reason: "malformed" | "id-mismatch" = "malformed"): never {
  const diagnostic = nfUnitDiagnostic(reason, field);
  throw Object.assign(new NfUnitError(diagnostic), {
    code: diagnostic.code,
    fault: diagnostic.fault,
    reason: diagnostic.reason,
    field: diagnostic.field,
    repair: diagnostic.repair,
  });
}

// ── The installable record ─────────────────────────────────────────────────

/** One interpreted server record as the Worker installs it: the record and every roster unit. */
export interface InterpretedServerRecord {
  readonly recordId: NfRecordId;
  readonly record: NfRecordV1;
  /** Each roster unit's parsed canonical value, in record roster order. Decoded by the Worker. */
  readonly units: readonly unknown[];
}

interface UnitServerRows {
  readonly path: string;
  readonly server: {
    readonly routes: readonly NfServerRouteRowV1[];
    readonly queries: readonly NfServerQueryRowV1[];
  } | null;
}

/**
 * The image routes of the record's server units: each unit route row with its `nf` handler
 * kind. `PinnedVersion` composes them with the image's module routes, so route resolution,
 * operation routing and request authority read the record's rows.
 */
export function interpretedServerRoutesOf(
  interpreted: InterpretedServerRecord,
): readonly RouteEntry[] {
  const routes: RouteEntry[] = [];
  for (const value of interpreted.units) {
    for (const row of (value as UnitServerRows).server?.routes ?? []) {
      const { handler, ...fields } = row;
      routes.push(
        Object.freeze({
          ...fields,
          handler: Object.freeze({ kind: "nf" as const, ...handler }),
        }) as unknown as RouteEntry,
      );
    }
  }
  return Object.freeze(routes);
}

// ── In-process issuer ───────────────────────────────────────────────────────

/**
 * A prepared server record as its issuer holds it: the record and each unit's canonical bytes.
 * The issuer never parses a unit; a host parses the bytes it installs.
 */
export interface IssuedServerRecord {
  readonly id: NfRecordId;
  readonly record: NfRecordV1;
  /** The stored root bytes (the id preimage). */
  readonly recordBytes: Uint8Array;
  /** The host-binding parts the root names, by content id. */
  readonly recordParts: ReadonlyMap<`b3:${string}`, Uint8Array>;
  /** Each roster unit's canonical bytes (the id preimage), by unit id. */
  readonly units: ReadonlyMap<NfUnitId, Uint8Array>;
}

/**
 * The issuer's prepared server records in this process, by record id (a host in the
 * issuer's process trusts them). Bounded: the oldest is dropped first. A process that did not
 * prepare a record reads it from durable storage (`storedServerRecordOf`) and retains it.
 */
const ISSUED_SERVER_RECORDS = new Map<NfRecordId, IssuedServerRecord>();
const ISSUED_SERVER_RECORD_LIMIT = 64;

export function retainIssuedServerRecord(issued: IssuedServerRecord): void {
  ISSUED_SERVER_RECORDS.delete(issued.id);
  ISSUED_SERVER_RECORDS.set(issued.id, issued);
  while (ISSUED_SERVER_RECORDS.size > ISSUED_SERVER_RECORD_LIMIT) {
    ISSUED_SERVER_RECORDS.delete(ISSUED_SERVER_RECORDS.keys().next().value!);
  }
}

export function issuedServerRecordOf(id: string): IssuedServerRecord | undefined {
  return ISSUED_SERVER_RECORDS.get(id as NfRecordId);
}

/**
 * The server successor message for `recordId` against `basis`, from the in-process issuer: the
 * record and the units `basis` lacks (every unit when the basis is null or unknown here). The
 * retained canonical bytes are spliced, not re-encoded. Refuses KST_HISTORY_INTEGRITY_FAILED when this process does not
 * hold the record.
 */
export function encodeIssuedServerSuccessor(input: {
  readonly recordId: string;
  readonly basis: string | null;
  readonly binding: Extract<NfExchangeBindingV1, { readonly kind: "server" }>;
}): Uint8Array {
  const issued = issuedServerRecordOf(input.recordId);
  if (issued === undefined) throw new InterpretedClosureMissingError(input.recordId, null);
  return encodeServerSuccessorOf({ issued, basis: input.basis, binding: input.binding });
}

/** {@link encodeIssuedServerSuccessor} for a record in hand (issued here or read from storage). */
export function encodeServerSuccessorOf(input: {
  readonly issued: IssuedServerRecord;
  readonly basis: string | null;
  /** `release`: an early or preview candidate's record (`parseCandidateServerSuccessor`). */
  readonly binding: Extract<NfExchangeBindingV1, { readonly kind: "server" | "release" }>;
}): Uint8Array {
  const issued = input.issued;
  const basis = input.basis === null ? undefined : issuedServerRecordOf(input.basis);
  const held = new Set(basis?.record.units.map((unit) => unit.unitId) ?? []);
  const units = issued.record.units
    .filter((row) => !held.has(row.unitId))
    .map((row) => {
      const bytes = issued.units.get(row.unitId);
      if (bytes === undefined) throw new InterpretedClosureMissingError(issued.id, row.unitId);
      return { id: row.unitId, bytes };
    });
  return encodeNfSuccessorV1({
    abi: "nf-successor/6",
    projection: "server",
    // The basis names the host's record even when this issuer no longer holds it; then every
    // unit travels.
    basis: input.basis as NfRecordId | null,
    record: { id: issued.id, bytes: issued.recordBytes, parts: issued.recordParts },
    units,
    correspondence: null,
    binding: input.binding,
  });
}

/**
 * The server record `recordId` names, read from durable storage (the accepted publication's
 * `server-data` files). The record is decoded as stored bytes; unit bytes are kept as read, and a
 * host parses them when it installs them. A record or unit the storage lacks refuses KST_HISTORY_INTEGRITY_FAILED
 * `missing-closure` naming it; nothing is recompiled.
 *
 * Precondition (caller-verified): `read(id)` returns only bytes already bound to `id`, so this
 * function checks no ids. It neither re-hashes the record or unit bytes nor compares the decoded
 * record's own id with `recordId`. Callers bind ids to bytes before calling: accepted history
 * verifies its material against the committed ids, and a publication's `server-data` files are
 * covered by the publication digest checked on read. A `read` that can return substituted bytes
 * makes this function return a wrong record.
 */
export function storedServerRecordOf(
  recordId: string,
  /** `role`: what the id names, which selects the domain a caller that verifies hashes it in. */
  read: (id: string, role: "record" | "part" | "unit") => Uint8Array | undefined,
): IssuedServerRecord {
  const recordBytes = read(recordId, "record");
  if (recordBytes === undefined) throw new InterpretedClosureMissingError(recordId, null);
  // A host-binding part the storage lacks refuses KST_HISTORY_INTEGRITY_FAILED naming it.
  const recordParts = new Map<`b3:${string}`, Uint8Array>();
  const record = decodeNfRecordV1(recordBytes, { verify: "stored" }, (partId) => {
    const bytes = read(partId, "part");
    if (bytes === undefined) throw new InterpretedClosureMissingError(recordId, partId);
    recordParts.set(partId, bytes);
    return bytes;
  });
  if (record.projection !== "server") return undecodable("record.projection");
  const units = new Map<NfUnitId, Uint8Array>();
  for (const row of record.units) {
    const bytes = read(row.unitId, "unit");
    if (bytes === undefined) throw new InterpretedClosureMissingError(recordId, row.unitId);
    units.set(row.unitId, bytes);
  }
  workCount("server-host.interpreted-stored-record.units", units.size);
  return Object.freeze({ id: recordId as NfRecordId, record, recordBytes, recordParts, units });
}

// ── Host-child retained units ───────────────────────────────────────────────

/**
 * Records and unit values the host child holds, independent of any Worker. A record is
 * held while a live holder runs it (an application image, or a program activation), while a holder
 * installs it (staged for that holder until it binds or releases), and the last staged record
 * until the next one; a unit while a held record names it. A new Worker generation installs from
 * here.
 *
 * Staging per holder keeps concurrent installs apart: activation A stages RA, activation B stages
 * RB before A's Worker answers; RA stays held for A, so `bind(A, RA)` finds it.
 */
export class InterpretedUnitStore {
  readonly #records = new Map<NfRecordId, NfRecordV1>();
  readonly #units = new Map<NfUnitId, unknown>();
  readonly #recordByHolder = new Map<string, NfRecordId | null>();
  /** The record each holder is installing; at most one per holder, replaced by its next put. */
  readonly #stagedByHolder = new Map<string, NfRecordId>();
  #staged: NfRecordId | undefined;

  record(id: string): NfRecordV1 | undefined {
    return this.#records.get(id as NfRecordId);
  }

  unit(id: string): unknown {
    return this.#units.get(id as NfUnitId);
  }

  /** The record a live image runs: null for an image without interpreted server code. */
  recordOfImage(image: ReleaseImageId): NfRecordId | null | undefined {
    return this.#recordByHolder.get(image);
  }

  /** The record staged last, which a successor issued against this host may name as its basis. */
  latest(): NfRecordId | null {
    return this.#staged ?? null;
  }

  /**
   * Hold `record` and the `units` it lacks here. Every roster unit must then be held. With
   * `holder`, the record stays held for that holder until it binds a record or releases.
   */
  put(
    id: NfRecordId,
    record: NfRecordV1,
    units: ReadonlyMap<NfUnitId, unknown>,
    holder?: string,
  ): void {
    this.#store(id, record, units);
    this.#staged = id;
    if (holder !== undefined) this.#stagedByHolder.set(holder, id);
    this.#prune();
  }

  /**
   * Hold `record` and the `units` it lacks for `holder` (an early preparation) until it releases,
   * without staging it: {@link latest} and every image's record are unchanged.
   */
  hold(
    holder: string,
    id: NfRecordId,
    record: NfRecordV1,
    units: ReadonlyMap<NfUnitId, unknown>,
  ): void {
    this.#store(id, record, units);
    this.#stagedByHolder.set(holder, id);
    this.#prune();
  }

  #store(id: NfRecordId, record: NfRecordV1, units: ReadonlyMap<NfUnitId, unknown>): void {
    for (const { unitId } of record.units) {
      if (!units.has(unitId) && !this.#units.has(unitId))
        throw new InterpretedClosureMissingError(id, unitId);
    }
    let fromRetained = 0;
    for (const { unitId } of record.units) {
      const received = units.get(unitId);
      if (received === undefined) fromRetained += 1;
      else if (!this.#units.has(unitId)) this.#units.set(unitId, received);
    }
    workCount("server-host.interpreted-install.units-from-retained", fromRetained);
    this.#records.set(id, record);
  }

  /** The installable form of a held record: the record and its decoded roster units. */
  installable(id: string): InterpretedServerRecord | undefined {
    const record = this.#records.get(id as NfRecordId);
    if (record === undefined) return undefined;
    const units = record.units.map(({ unitId }) => {
      const value = this.#units.get(unitId);
      if (value === undefined) throw new InterpretedClosureMissingError(id, unitId);
      return value;
    });
    return Object.freeze({
      recordId: id as NfRecordId,
      record,
      units: Object.freeze(units),
    });
  }

  /** `holder` (a live image, or a program activation id) runs `recordId` (or no interpreted code). */
  bind(holder: string, recordId: NfRecordId | null): void {
    this.#recordByHolder.set(holder, recordId);
    if (this.#stagedByHolder.delete(holder)) this.#prune();
  }

  /** `holder` retired, or its install failed before it bound a record. */
  release(holder: string): void {
    const bound = this.#recordByHolder.delete(holder);
    const staged = this.#stagedByHolder.delete(holder);
    if (bound || staged) this.#prune();
  }

  #prune(): void {
    const live = new Set<NfRecordId>(
      [...this.#recordByHolder.values()].filter((id): id is NfRecordId => id !== null),
    );
    for (const id of this.#stagedByHolder.values()) live.add(id);
    if (this.#staged !== undefined) live.add(this.#staged);
    for (const id of [...this.#records.keys()]) if (!live.has(id)) this.#records.delete(id);
    const units = new Set<NfUnitId>();
    for (const id of live)
      for (const row of this.#records.get(id)?.units ?? []) units.add(row.unitId);
    for (const id of [...this.#units.keys()]) if (!units.has(id)) this.#units.delete(id);
  }
}

/**
 * Hold the issuer's in-process record for `recordId` in `store` when the store lacks it, parsing
 * only the units the store lacks. Returns false when this process has no issuer copy either.
 */
export function retainIssuedRecordIn(store: InterpretedUnitStore, recordId: string): boolean {
  if (store.record(recordId) !== undefined) return true;
  const issued = issuedServerRecordOf(recordId);
  if (issued === undefined) return false;
  const units = new Map<NfUnitId, unknown>();
  for (const [id, bytes] of issued.units)
    if (store.unit(id) === undefined) units.set(id, JSON.parse(new TextDecoder().decode(bytes)));
  store.put(issued.id, issued.record, units);
  return true;
}

/**
 * Hold, in `store`, the record of a version's successor message read from storage (the tenant
 * deploy's version-local `server-successor.json`) for an image that names `recordId`.
 * The reader verifies the bytes once: the record and each carried unit against its id,
 * the record id against the image's and the binding against the image. A warm or pin-policy
 * materialization installs a fresh generation, so the message's `basis` is not compared with a
 * running record. Refuses KST_EXECUTION_UNIT_UNDECODABLE for bytes that fail those checks and KST_HISTORY_INTEGRITY_FAILED when carried plus
 * held units do not cover the record.
 */
export function retainStoredServerSuccessorIn(
  store: InterpretedUnitStore,
  bytes: Uint8Array,
  expected: { readonly sourceReleaseImageId: string; readonly recordId: string },
): void {
  const parsed = parseServerSuccessor(bytes, "stored");
  if (parsed.binding.sourceReleaseImageId !== expected.sourceReleaseImageId)
    undecodable("binding.sourceReleaseImageId");
  if (parsed.binding.program !== undefined) undecodable("binding.program");
  if (parsed.recordId !== expected.recordId) undecodable("record.id");
  store.put(parsed.recordId, parsed.record, parsed.units);
}

// ── Successor admission ─────────────────────────────────────────────────────

/** A parsed server successor message: its head, record and carried unit values. */
export interface ParsedServerSuccessor {
  readonly basis: NfRecordId | null;
  readonly recordId: NfRecordId;
  readonly record: NfRecordV1;
  /** Carried unit values by id; each is on the record roster at its own path. Decoded by the Worker. */
  readonly units: ReadonlyMap<NfUnitId, unknown>;
  readonly binding: Extract<NfExchangeBindingV1, { readonly kind: "server" }>;
}

/**
 * Parse one server successor message once: its head and record are validated, and each carried
 * unit's path and projection are checked against the record roster (the Worker decodes the unit
 * itself). Refuses KST_EXECUTION_UNIT_UNDECODABLE when the message is malformed or is not a server message. Nothing is
 * held. `verify: "stored"` is for bytes read from storage: the record and every carried
 * unit are also checked against their ids (KST_EXECUTION_UNIT_UNDECODABLE `id-mismatch`).
 */
export function parseServerSuccessor(
  bytes: Uint8Array,
  verify: "issuer" | "stored" = "issuer",
): ParsedServerSuccessor {
  const parsed = parseServerMessage(bytes, verify);
  if (parsed.binding.kind !== "server") return undecodable("binding");
  return parsed as ParsedServerSuccessor;
}

/**
 * Parse the server record an early or preview line carries for its candidate, from its issuer: a
 * server message whose binding is `release` (it names the candidate publication and activates
 * nothing). Its basis is not compared with the running record: a unit it omits must already be
 * held by the host, which refuses KST_HISTORY_INTEGRITY_FAILED `missing-closure` otherwise when it holds the record.
 */
export function parseCandidateServerSuccessor(
  bytes: Uint8Array,
): Omit<ParsedServerSuccessor, "binding"> {
  const parsed = parseServerMessage(bytes, "issuer");
  if (parsed.binding.kind !== "release") return undecodable("binding");
  return parsed;
}

function parseServerMessage(
  bytes: Uint8Array,
  verify: "issuer" | "stored",
): Omit<ParsedServerSuccessor, "binding"> & { readonly binding: NfExchangeBindingV1 } {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undecodable("message");
  }
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !Array.isArray((value as { units?: unknown }).units)
  ) {
    return undecodable("message");
  }
  const carried = (value as { readonly units: readonly unknown[] }).units;
  // Head and record only: the carried units are checked below and decoded by the Worker.
  const head = decodeNfSuccessorV1({ ...(value as object), units: [] }, { verify });
  if (head.projection !== "server") return undecodable("binding");
  const record = head.record.value;
  const rosterPath = new Map<string, string>(record.units.map((row) => [row.unitId, row.path]));
  const units = new Map<NfUnitId, unknown>();
  let previous: string | undefined;
  carried.forEach((item, index) => {
    const row = item as { readonly id?: unknown; readonly bytes?: unknown } | null;
    const unit = row?.bytes as
      | { readonly path?: unknown; readonly projection?: unknown }
      | null
      | undefined;
    if (
      typeof row !== "object" ||
      row === null ||
      typeof row.id !== "string" ||
      typeof unit !== "object" ||
      unit === null ||
      Array.isArray(unit)
    )
      return undecodable(`units[${index}]`);
    if (previous !== undefined && !(previous < row.id)) return undecodable(`units[${index}].id`);
    previous = row.id;
    // A unit the record does not name is not installable; a misplaced one is refused at its id.
    if (rosterPath.get(row.id) !== unit.path || unit.projection !== "server")
      return undecodable(`units[${index}].id`);
    if (verify === "stored" && nfUnitIdOf(canonicalJsonBytes(unit)) !== row.id) {
      return undecodable(`units[${index}].id`, "id-mismatch");
    }
    units.set(row.id as NfUnitId, unit);
  });
  return Object.freeze({
    basis: head.basis,
    recordId: head.record.id,
    record,
    units,
    binding: head.binding,
  });
}

/** A received server successor, admitted and held: the record id the target image must name. */
export interface AdmittedServerSuccessor {
  readonly recordId: NfRecordId;
  readonly binding: Extract<NfExchangeBindingV1, { readonly kind: "server" }>;
}

/** What the authenticated application activation the message rides with names. */
export interface ExpectedServerSuccessor {
  readonly sourceReleaseImageId: string;
  /** The image's `serverRecordId`; undefined when the image runs no interpreted code. */
  readonly recordId: string | undefined;
  /** The activation's accepted selector, when it carries one. */
  readonly acceptedSelector?: {
    readonly acceptedRevisionId: string;
    readonly acceptedRecordId: string;
  };
}

/**
 * Admit one server successor message for the host that runs `runningRecordId` (null: none). Refuses
 * KST_EXECUTION_UNIT_UNDECODABLE `malformed` when the message is malformed or names another image, program binding,
 * accepted selector or record than `expected` (checked before anything is held), KST_SERVER_SUCCESSOR_BASIS_MISMATCH when
 * `basis` is not the running record, KST_HISTORY_INTEGRITY_FAILED when received plus retained units do not cover the
 * record. On success the store holds the record.
 */
export function admitServerSuccessor(input: {
  readonly store: InterpretedUnitStore;
  readonly bytes: Uint8Array;
  readonly runningRecordId: NfRecordId | null;
  readonly reason: InterpretedPredecessorMismatchReason;
  readonly expected: ExpectedServerSuccessor;
}): AdmittedServerSuccessor {
  const parsed = parseServerSuccessor(input.bytes);
  const { binding } = parsed;
  const { expected } = input;
  if (binding.sourceReleaseImageId !== expected.sourceReleaseImageId)
    undecodable("binding.sourceReleaseImageId");
  if (binding.program !== undefined) undecodable("binding.program");
  if (expected.acceptedSelector !== undefined) {
    if (
      binding.acceptedSelector.acceptedRevisionId !== expected.acceptedSelector.acceptedRevisionId
    ) {
      undecodable("binding.acceptedSelector.acceptedRevisionId");
    }
    if (binding.acceptedSelector.acceptedRecordId !== expected.acceptedSelector.acceptedRecordId) {
      undecodable("binding.acceptedSelector.acceptedRecordId");
    }
  }
  if (parsed.recordId !== expected.recordId) undecodable("record.id");
  if (parsed.basis !== input.runningRecordId) {
    throw new InterpretedPredecessorMismatchError(
      input.reason,
      parsed.basis,
      input.runningRecordId,
    );
  }
  input.store.put(parsed.recordId, parsed.record, parsed.units);
  return Object.freeze({ recordId: parsed.recordId, binding: parsed.binding });
}
