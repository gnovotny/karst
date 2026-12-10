/**
 * The NF record: the record-wide tables over one
 * projection's units. Its canonical JSON bytes are hashed once into the `NfRecordId`.
 * `prepareNfRecord` builds it over every unit; `updateNfRecord`
 * applies changed units to a predecessor with the same result.
 */
import { canonicalJsonText } from "@karst/crypto";
import {
  encodeOwnedNfRecordV1,
  sameHostBindingV1,
  type EncodedNfRecordV1,
  type EnvironmentBindingRequirement,
  type ExternalPartitionDependency,
  type InterpreterProfile,
  type NfDiagnostic,
  type NfExternalTargetRowV1,
  type NfRecordUnitRefV1,
  type NfRecordV1,
  type NfRecordProfileV1,
  type PartitionManifest,
  type SharedCallGrant,
  type SharedHostBinding,
} from "@karst/nf-core";
import { bindNfRecordClosure, nfRecordIdOf, type NfRecordId } from "@karst/atlas";
import { workCount, workTimed } from "@karst/crypto/work";

import {
  LINKER_ABI,
  bindingKey,
  canonicalDiagnostics,
  compareFields,
  compareText,
  projectInvariantDiagnostic,
  qualificationDiagnostic,
} from "./link-support";
import { withChanges } from "./layered-map";
import { sharedHostBindingKey } from "./shared-bindings";
import type { NfProjectionBasis, PreparedNfUnit } from "./unit-preparation";

export interface NfRecordInput {
  readonly basis: NfProjectionBasis;
  readonly profile: NfRecordProfileV1;
  /** Validated by `validateNfRecordTables`. */
  readonly entries: PartitionManifest["entries"];
  /** Validated by `validateNfRecordTables`. */
  readonly partitionDependencyEdges: PartitionManifest["partitionDependencyEdges"];
  /** Every owned module's prepared unit, by path. */
  readonly units: ReadonlyMap<string, PreparedNfUnit>;
  /** The external-target row of one used external slot (no artifact digest). */
  readonly externalTarget: (row: ExternalPartitionDependency) => NfExternalTargetRowV1;
  /** The host-binding rows of the used environment rows. */
  readonly hostBindings: (
    used: readonly EnvironmentBindingRequirement[],
  ) => readonly SharedHostBinding[];
  readonly callGrants: readonly SharedCallGrant[];
  readonly siteRosterId: `b3:${string}` | null;
  /** Server only: the project's default commit mode, when it is not the default transaction. */
  readonly commit?: "autocommit";
  /** Client only: `execution.attachmentHooks` is on (`NfRecordV1.attachmentHooks`). */
  readonly attachmentHooks?: true;
}

export type NfRecordResult =
  | {
      readonly ok: true;
      readonly record: NfRecordV1;
      /** The stored root bytes (the id preimage). */
      readonly bytes: Uint8Array;
      /** The host-binding parts the root names, by content id. */
      readonly parts: ReadonlyMap<`b3:${string}`, Uint8Array>;
      readonly id: NfRecordId;
      /** Every slot the units bind, to its unit path: a later update checks slot uniqueness by changed keys against it. */
      readonly slots: ReadonlyMap<string, string>;
    }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

type RecordEntry = PartitionManifest["entries"][number];

/** An entry names an owned declaration of an owned module (exported, under module grain). */
function entryRefused(basis: NfProjectionBasis, entry: RecordEntry): boolean {
  const record = basis.resolution.declaration({
    modulePath: entry.modulePath,
    localName: entry.exportName,
  });
  return (
    record === undefined ||
    // A cross-host entry may target an unexported `"use server"` function.
    (!record.exported && basis.linkingAbi !== "nf-declaration-grain/2") ||
    !basis.owns(entry.modulePath, entry.exportName)
  );
}

const entryDiagnostic = (entry: RecordEntry): NfDiagnostic =>
  qualificationDiagnostic("invalid-entry", entry.modulePath, entry.exportName, {
    entry: entry.entryId,
  });

/**
 * Entry and partition-graph checks over the manifest's record-level rows. Cold preparation runs
 * them with the manifest's other row checks, before any unit resolves.
 */
export function validateNfRecordTables(
  basis: NfProjectionBasis,
  tables: {
    readonly entries: PartitionManifest["entries"];
    /** Every candidate external row, used or not. */
    readonly externalCandidates: readonly ExternalPartitionDependency[];
    readonly partitionDependencyEdges: PartitionManifest["partitionDependencyEdges"];
  },
  diagnostics: NfDiagnostic[],
): void {
  const seenEntryIds = new Set<string>();
  for (const entry of tables.entries) {
    if (seenEntryIds.has(entry.entryId) || entryRefused(basis, entry))
      diagnostics.push(entryDiagnostic(entry));
    seenEntryIds.add(entry.entryId);
  }
  const partitionIds = new Set<string>([basis.partitionId]);
  for (const external of tables.externalCandidates) partitionIds.add(external.target.partitionId);
  const adjacency = new Map<string, Set<string>>();
  const seenEdges = new Set<string>();
  for (const edge of tables.partitionDependencyEdges) {
    const key = `${edge.fromPartitionId}\0${edge.toPartitionId}`;
    if (
      seenEdges.has(key) ||
      !partitionIds.has(edge.fromPartitionId) ||
      !partitionIds.has(edge.toPartitionId)
    ) {
      diagnostics.push(
        qualificationDiagnostic("unsupported-external-binding", undefined, undefined, {
          binding: `${edge.fromPartitionId}->${edge.toPartitionId}`,
        }),
      );
    }
    seenEdges.add(key);
    const targets = adjacency.get(edge.fromPartitionId) ?? new Set<string>();
    targets.add(edge.toPartitionId);
    adjacency.set(edge.fromPartitionId, targets);
  }
  for (const external of tables.externalCandidates) {
    if (!adjacency.get(basis.partitionId)?.has(external.target.partitionId)) {
      diagnostics.push(
        qualificationDiagnostic(
          "unsupported-external-binding",
          external.importingModulePath,
          external.localName,
          {
            binding: external.localName,
          },
        ),
      );
    }
  }
  const visit = (node: string, visiting: Set<string>, visited: Set<string>): boolean => {
    if (visiting.has(node)) return node === basis.partitionId;
    if (visited.has(node)) return false;
    visiting.add(node);
    for (const next of adjacency.get(node) ?? []) {
      if (next === basis.partitionId || visit(next, visiting, visited)) return true;
    }
    visiting.delete(node);
    visited.add(node);
    return false;
  };
  if (visit(basis.partitionId, new Set(), new Set()))
    diagnostics.push(qualificationDiagnostic("dependency-cycle"));
}

/**
 * Module evaluation order: a depth-first post-order over each module's initialization
 * dependencies, roots in path order. A back edge refuses
 * `dependency-cycle` once, at the first module on the cycle in path order.
 */
export function nfInitializationOrder(
  paths: readonly string[],
  dependencies: (modulePath: string) => readonly string[],
  diagnostics: NfDiagnostic[],
): readonly string[] {
  const ordered: string[] = [];
  const done = new Set<string>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const visit = (modulePath: string): void => {
    stack.push(modulePath);
    onStack.add(modulePath);
    for (const target of dependencies(modulePath)) {
      if (onStack.has(target)) {
        const cycle = stack.slice(stack.indexOf(target)).sort(compareText);
        diagnostics.push(qualificationDiagnostic("dependency-cycle", cycle[0]));
      } else if (!done.has(target)) {
        visit(target);
      }
    }
    stack.pop();
    onStack.delete(modulePath);
    done.add(modulePath);
    ordered.push(modulePath);
  };
  workCount("nf.initialization-order.modules", paths.length);
  for (const modulePath of [...paths].sort(compareText)) {
    if (!done.has(modulePath)) visit(modulePath);
  }
  return ordered;
}

const tableDiagnostic = (
  kind: string,
  modulePath?: string,
  localName?: string,
  binding?: string,
): NfDiagnostic =>
  qualificationDiagnostic(
    "unsupported-external-binding",
    modulePath,
    localName,
    binding === undefined ? { kind } : { binding, kind },
  );

const edgeKey = (fromPartitionId: string, toPartitionId: string): string =>
  `${fromPartitionId}\0${toPartitionId}`;

/** A unit's slots with their local names, in the order the record checks them. */
function slotRows(
  prepared: PreparedNfUnit,
): readonly (readonly [slot: string, localName: string])[] {
  return [
    ...prepared.usedExternals.map((row) => [row.localSlot, row.localName] as const),
    ...prepared.usedEnvironment.map((row) => [row.localSlot, row.localName] as const),
    ...prepared.unit.crossHost.map((row) => [row.localSlot, row.localName] as const),
  ];
}

/** The external-target row of one used external slot, refused unless it is that slot's row. */
function externalTargetRow(
  input: {
    readonly externalTarget: (row: ExternalPartitionDependency) => NfExternalTargetRowV1;
  },
  row: ExternalPartitionDependency,
  diagnostics: NfDiagnostic[],
): NfExternalTargetRowV1 {
  const target = input.externalTarget(row);
  if (target.slot !== row.localSlot)
    diagnostics.push(projectInvariantDiagnostic(row.importingModulePath, row.localName));
  return target;
}

function checkDependencyEdge(
  basis: NfProjectionBasis,
  edges: ReadonlySet<string>,
  row: ExternalPartitionDependency,
  diagnostics: NfDiagnostic[],
): void {
  if (!edges.has(edgeKey(basis.partitionId, row.target.partitionId))) {
    diagnostics.push(
      tableDiagnostic(
        "missing-dependency-edge",
        row.importingModulePath,
        row.localName,
        row.localName,
      ),
    );
  }
}

/**
 * Host-binding rows against the used environment rows they serve: exactly one row of the
 * importing module's profile per used row, naming its specifier and export, and no other rows.
 */
function checkHostBindings(
  rows: readonly SharedHostBinding[],
  used: readonly EnvironmentBindingRequirement[],
  profileOf: (modulePath: string) => InterpreterProfile,
  diagnostics: NfDiagnostic[],
): void {
  const expected = new Map<string, EnvironmentBindingRequirement>();
  for (const row of used)
    expected.set(
      sharedHostBindingKey({ slot: row.localSlot, profile: profileOf(row.importingModulePath) }),
      row,
    );
  const seen = new Set<string>();
  for (const binding of rows) {
    const key = sharedHostBindingKey(binding);
    const row = expected.get(key);
    if (
      row === undefined ||
      seen.has(key) ||
      row.specifier !== binding.specifier ||
      row.importedName !== binding.exportName
    ) {
      diagnostics.push(
        tableDiagnostic(
          "host-binding-table",
          row?.importingModulePath,
          row?.localName,
          binding.slot,
        ),
      );
    }
    seen.add(key);
  }
  for (const [key, row] of expected) {
    if (!seen.has(key))
      diagnostics.push(
        tableDiagnostic(
          "host-binding-table",
          row.importingModulePath,
          row.localName,
          row.localSlot,
        ),
      );
  }
}

/** A grant is a strict module's binding to a relaxed module's declaration that the units hold. */
function grantHeld(
  grant: SharedCallGrant,
  unitOf: (modulePath: string) => PreparedNfUnit | undefined,
): boolean {
  const source = unitOf(grant.from.modulePath)?.unit;
  return (
    source?.profile === "strict" &&
    unitOf(grant.to.modulePath)?.unit.profile === "relaxed" &&
    source.bindings.some(
      (binding) =>
        binding.kind === "internal-cell" &&
        binding.local === grant.from.localName &&
        binding.to.modulePath === grant.to.modulePath &&
        binding.to.localName === grant.to.localName,
    )
  );
}

const grantDiagnostic = (grant: SharedCallGrant): NfDiagnostic =>
  tableDiagnostic(
    "call-grant-table",
    grant.from.modulePath,
    grant.from.localName,
    grant.from.localName,
  );

/**
 * The record's tables must follow from its units, or the record would commit authority no unit
 * holds (or omit authority a unit needs): every used environment row has exactly one host binding
 * of its module's profile naming the row's specifier and export, and no other binding rows exist;
 * every used external target's partition has a dependency edge from this partition; every grant
 * is a strict module's binding to a relaxed module's declaration that the units hold.
 */
function validateRecordTables(
  input: NfRecordInput,
  usedExternals: readonly ExternalPartitionDependency[],
  usedEnvironment: readonly EnvironmentBindingRequirement[],
  hostBindings: readonly SharedHostBinding[],
  diagnostics: NfDiagnostic[],
): void {
  const { basis } = input;
  const edges = new Set(
    input.partitionDependencyEdges.map((edge) => edgeKey(edge.fromPartitionId, edge.toPartitionId)),
  );
  for (const row of usedExternals) checkDependencyEdge(basis, edges, row, diagnostics);
  checkHostBindings(
    hostBindings,
    usedEnvironment,
    (path) => input.units.get(path)!.unit.profile,
    diagnostics,
  );
  const grants = new Set<string>();
  for (const grant of input.callGrants) {
    const from = bindingKey(grant.from);
    if (!grantHeld(grant, (path) => input.units.get(path)) || grants.has(from))
      diagnostics.push(grantDiagnostic(grant));
    grants.add(from);
  }
}

/** The keyed tables of a record, each in the codec's canonical row order. */
interface RecordTables {
  readonly units: readonly NfRecordUnitRefV1[];
  readonly entries: readonly RecordEntry[];
  readonly externalTargets: readonly NfExternalTargetRowV1[];
  readonly partitionDependencyEdges: PartitionManifest["partitionDependencyEdges"];
  readonly hostBindings: readonly SharedHostBinding[];
  readonly callGrants: readonly SharedCallGrant[];
}

const byEntryId = (left: RecordEntry, right: RecordEntry): number =>
  compareText(left.entryId, right.entryId);
const bySlot = <T extends { readonly slot: string }>(left: T, right: T): number =>
  compareText(left.slot, right.slot);
const byBindingKey = (left: SharedHostBinding, right: SharedHostBinding): number =>
  compareFields([left.slot, right.slot], [left.profile, right.profile]);
const byGrantSource = (left: SharedCallGrant, right: SharedCallGrant): number =>
  compareFields(
    [left.from.modulePath, right.from.modulePath],
    [left.from.localName, right.from.localName],
  );

const entryRows = (entries: readonly RecordEntry[]): readonly RecordEntry[] =>
  [...entries].sort(byEntryId).map((entry) => ({
    entryId: entry.entryId,
    modulePath: entry.modulePath,
    exportName: entry.exportName,
    callAbi: entry.callAbi,
  }));

const edgeRows = (
  edges: PartitionManifest["partitionDependencyEdges"],
): PartitionManifest["partitionDependencyEdges"] =>
  edges
    .map((edge) => ({ fromPartitionId: edge.fromPartitionId, toPartitionId: edge.toPartitionId }))
    .sort((left, right) =>
      compareFields(
        [left.fromPartitionId, right.fromPartitionId],
        [left.toPartitionId, right.toPartitionId],
      ),
    );

/** The record value over final tables in canonical order, so it equals its decoded form. */
function recordValue(input: {
  readonly basis: NfProjectionBasis;
  readonly profile: NfRecordProfileV1;
  readonly tables: RecordTables;
  readonly initialization: readonly string[];
  readonly siteRosterId: `b3:${string}` | null;
  readonly commit?: "autocommit" | undefined;
  readonly attachmentHooks?: true | undefined;
}): NfRecordV1 {
  const { basis, tables } = input;
  return {
    abi: "nf-record/6",
    projection: basis.projection,
    partitionId: basis.partitionId,
    linkingAbi: basis.linkingAbi,
    linkerAbi: LINKER_ABI,
    profile: input.profile,
    units: tables.units,
    entries: tables.entries,
    externalTargets: tables.externalTargets,
    partitionDependencyEdges: tables.partitionDependencyEdges,
    hostBindings: tables.hostBindings,
    callGrants: tables.callGrants,
    initialization: input.initialization,
    siteRosterId: input.siteRosterId,
    ...(input.commit === undefined ? {} : { commit: input.commit }),
    ...(input.attachmentHooks === true ? { attachmentHooks: true as const } : {}),
  };
}

/**
 * Encode and hash once. The result's record is the validated one (`encodeOwnedNfRecordV1`): deeply
 * frozen copies of the caller's rows, so a successor that keeps its rows validates and encodes only
 * its new ones. Host-binding parts unchanged since `previous` are taken from it.
 */
function encodedRecord(
  fresh: NfRecordV1,
  slots: ReadonlyMap<string, string>,
  previous?: NfRecordV1,
): NfRecordResult {
  let record: NfRecordV1;
  let encoded: EncodedNfRecordV1;
  let encodedBytes: number;
  try {
    ({ record, encoded, fresh: encodedBytes } = encodeOwnedNfRecordV1(fresh, previous));
  } catch {
    return { ok: false, diagnostics: [projectInvariantDiagnostic()] };
  }
  const { bytes, parts } = encoded;
  // What was serialized afresh, and the root bytes the id hashes once.
  workCount("nf.record-encode.bytes", encodedBytes);
  workCount("nf.record-root.bytes", bytes.length);
  const id = nfRecordIdOf(bytes);
  bindNfRecordClosure(bytes, {
    projection: record.projection,
    unitIds: record.units.map((row) => row.unitId),
    partIds: [...parts.keys()],
  });
  return { ok: true, record, bytes, parts, id, slots };
}

/** The roster must be exactly the basis's owned modules, each unit at its own path. */
function rosterInvariant(
  basis: NfProjectionBasis,
  paths: readonly string[] | readonly NfRecordUnitRefV1[],
  unitOf: (path: string) => PreparedNfUnit | undefined,
): boolean {
  if (paths.length !== basis.ownedModulePaths.size) return false;
  for (const row of paths) {
    const path = typeof row === "string" ? row : row.path;
    if (!basis.ownedModulePaths.has(path) || unitOf(path)?.unit.path !== path) return false;
  }
  return true;
}

/**
 * Build, encode and hash the record over prepared units: the unit roster, slot uniqueness across
 * units, the initialization order and the external-target, host-binding and grant tables.
 */
export function prepareNfRecord(input: NfRecordInput): NfRecordResult {
  const { basis } = input;
  const diagnostics: NfDiagnostic[] = [];
  const paths = [...input.units.keys()].sort(compareText);
  const unitOf = (path: string) => input.units.get(path)!;
  if (!rosterInvariant(basis, paths, unitOf))
    return { ok: false, diagnostics: [projectInvariantDiagnostic()] };

  const slots = new Map<string, string>();
  const usedExternals: ExternalPartitionDependency[] = [];
  const usedEnvironment: EnvironmentBindingRequirement[] = [];
  for (const path of paths) {
    const prepared = unitOf(path);
    for (const [slot, localName] of slotRows(prepared)) {
      if (slots.has(slot))
        diagnostics.push(
          qualificationDiagnostic("duplicate-binding", path, localName, { binding: localName }),
        );
      else slots.set(slot, path);
    }
    usedExternals.push(...prepared.usedExternals);
    usedEnvironment.push(...prepared.usedEnvironment);
  }
  const initialization = nfInitializationOrder(
    paths,
    (path) => unitOf(path).unit.initDependencies,
    diagnostics,
  );
  const externalTargets = usedExternals.map((row) => externalTargetRow(input, row, diagnostics));
  const hostBindings = [...input.hostBindings(usedEnvironment)];
  validateRecordTables(input, usedExternals, usedEnvironment, hostBindings, diagnostics);
  if (diagnostics.length > 0) return { ok: false, diagnostics };

  return encodedRecord(
    recordValue({
      basis,
      profile: input.profile,
      tables: {
        units: paths.map((path) => ({ path, unitId: unitOf(path).id })),
        entries: entryRows(input.entries),
        externalTargets: [...externalTargets].sort(bySlot),
        partitionDependencyEdges: edgeRows(input.partitionDependencyEdges),
        hostBindings: [...hostBindings].sort(byBindingKey),
        callGrants: [...input.callGrants].sort(byGrantSource),
      },
      initialization,
      siteRosterId: input.siteRosterId,
      commit: input.commit,
      attachmentHooks: input.attachmentHooks,
    }),
    slots,
  );
}

// ── Update by changed keys ──────────────────────────────────────────────────

/** A predecessor record with what its preparation retained. */
export interface NfRecordBasis {
  readonly record: NfRecordV1;
  /** Every unit of `record`, by path. */
  readonly units: ReadonlyMap<string, PreparedNfUnit>;
  /** The predecessor result's `slots`. */
  readonly slots: ReadonlyMap<string, string>;
}

export interface NfRecordUpdate {
  /** The successor's basis: its owned modules, ownership and resolution. */
  readonly basis: NfProjectionBasis;
  readonly previous: NfRecordBasis;
  /**
   * Changed paths: a prepared unit, or null for a removed module. A unit whose bytes are unchanged
   * may be named too; its table rows (external targets, host bindings) are then produced again,
   * which is how a changed installed library, host binding or external target of an otherwise
   * unchanged unit is applied.
   */
  readonly units: ReadonlyMap<string, PreparedNfUnit | null>;
  /** The complete entry rows when the roster changed. Absent: the predecessor's. */
  readonly entries?: PartitionManifest["entries"];
  /** The complete dependency edges when they changed. Absent: the predecessor's. */
  readonly partitionDependencyEdges?: PartitionManifest["partitionDependencyEdges"];
  /** The external-target row of one used external slot of a changed unit. */
  readonly externalTarget: (row: ExternalPartitionDependency) => NfExternalTargetRowV1;
  /** The host-binding rows of exactly the changed units' used environment rows. */
  readonly hostBindings: (
    used: readonly EnvironmentBindingRequirement[],
  ) => readonly SharedHostBinding[];
  /** The complete grant table when it changed. Absent: the predecessor's. */
  readonly callGrants?: readonly SharedCallGrant[];
  readonly siteRosterId: `b3:${string}` | null;
  /** See `NfRecordInput.commit`; not carried over from the predecessor. */
  readonly commit?: "autocommit";
  /** See `NfRecordInput.attachmentHooks`; not carried over from the predecessor. */
  readonly attachmentHooks?: true;
}

/**
 * Records `updateNfRecord` derived, each with its predecessor and the changed paths (sorted):
 * every unit row outside them is the predecessor's row. The predecessor is held weakly, so a chain
 * of successors does not keep every earlier record alive.
 */
const recordDeltas = new WeakMap<
  NfRecordV1,
  { readonly previous: WeakRef<NfRecordV1>; readonly changed: readonly string[] }
>();

/**
 * The paths whose units changed when `updateNfRecord` derived `record` from exactly `previous`
 * (both keyed by object), so a successor's per-unit work can visit only them; otherwise undefined.
 * Package-internal.
 */
export function nfRecordChangesSince(
  record: NfRecordV1,
  previous: NfRecordV1,
): readonly string[] | undefined {
  const delta = recordDeltas.get(record);
  return delta !== undefined && delta.previous.deref() === previous ? delta.changed : undefined;
}

export type NfRecordUpdateResult =
  | (Extract<NfRecordResult, { readonly ok: true }> & {
      /** Every unit of the successor record, by path: the next update's `previous.units`. */
      readonly units: ReadonlyMap<string, PreparedNfUnit>;
    })
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

const sameStrings = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, at) => value === right[at]);

const grantText = (grant: SharedCallGrant): string => canonicalJsonText(grant);
const entryText = (entry: RecordEntry): string =>
  canonicalJsonText({
    entryId: entry.entryId,
    modulePath: entry.modulePath,
    exportName: entry.exportName,
    callAbi: entry.callAbi,
  });

/**
 * The predecessor's unit roster with each changed path (sorted) replaced, added (a unit) or
 * removed (null). Every other row, and a changed path's row whose unit id is unchanged, is the
 * predecessor's row object.
 */
function splicedUnitRows(
  rows: readonly NfRecordUnitRefV1[],
  changedPaths: readonly string[],
  unitAt: (path: string) => PreparedNfUnit | null,
): readonly NfRecordUnitRefV1[] {
  const result: NfRecordUnitRefV1[] = [];
  let at = 0;
  for (const path of changedPaths) {
    const low = lowerBound(rows, at, (row) => compareText(row.path, path));
    while (at < low) result.push(rows[at++]!);
    const old = at < rows.length && rows[at]!.path === path ? rows[at++] : undefined;
    const next = unitAt(path);
    if (next !== null)
      result.push(
        old !== undefined && old.unitId === next.id
          ? old
          : Object.freeze({ path, unitId: next.id }),
      );
  }
  while (at < rows.length) result.push(rows[at++]!);
  return result;
}

/** The first index at or after `from` whose row does not compare below the sought key. */
function lowerBound<T>(rows: readonly T[], from: number, compare: (row: T) => number): number {
  let low = from;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compare(rows[middle]!) < 0) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The rows of `rows` (in slot order) whose slot is one of `slots`, in slot order. */
function rowsAtSlots<T extends { readonly slot: string }>(
  rows: readonly T[],
  slots: readonly string[],
): readonly T[] {
  const found: T[] = [];
  for (const slot of [...new Set(slots)].sort(compareText)) {
    for (
      let at = lowerBound(rows, 0, (row) => compareText(row.slot, slot));
      at < rows.length && rows[at]!.slot === slot;
      at += 1
    )
      found.push(rows[at]!);
  }
  return found;
}

const sameRows = <T>(
  left: readonly T[],
  right: readonly T[],
  same: (left: T, right: T) => boolean,
): boolean => left.length === right.length && left.every((row, at) => same(row, right[at]!));

/**
 * `rows` (canonical order) with each row equal to the predecessor's row of its key replaced by
 * that row, so encoding takes it as owned; the predecessor's array itself when every row is.
 */
function keptRows<T>(
  rows: readonly T[],
  previous: readonly T[],
  keyOf: (row: T) => string,
  same: (left: T, right: T) => boolean,
): readonly T[] {
  const before = new Map(previous.map((row) => [keyOf(row), row] as const));
  const kept = rows.map((row) => {
    const old = before.get(keyOf(row));
    return old !== undefined && same(old, row) ? old : row;
  });
  return kept.length === previous.length && kept.every((row, at) => row === previous[at])
    ? previous
    : kept;
}

const sameExternalTarget = (left: NfExternalTargetRowV1, right: NfExternalTargetRowV1): boolean =>
  left === right || canonicalJsonText(left) === canonicalJsonText(right);

/**
 * The successor record from the predecessor and the changed units, with the checks of
 * `prepareNfRecord` (and the entry rule of `validateNfRecordTables`) run only
 * over changed keys and what they reference: the changed units' slots against the retained slot
 * map; their external-target and host-binding rows; grants whose row, source or target unit
 * changed; entries whose row or module changed. The initialization order (and its cycle check) is
 * recomputed only when membership or a changed unit's initialization dependencies differ, since it
 * is a function of exactly those. The unit and slot maps are the predecessor's with the changed
 * keys applied (`withChanges`), the roster is the predecessor's spliced at the changed paths, and
 * a table whose rows the changed units leave equal is the predecessor's own array, so the encoding
 * validates and encodes only new rows (`encodeOwnedNfRecordV1`). The result is byte-identical to
 * `prepareNfRecord` over the final units and tables, which the record tests assert; refusals are
 * canonical.
 */
export function updateNfRecord(input: NfRecordUpdate): NfRecordUpdateResult {
  return workTimed("nf.record-update", () => updateNfRecordUntimed(input));
}

function updateNfRecordUntimed(input: NfRecordUpdate): NfRecordUpdateResult {
  const { basis, previous } = input;
  const diagnostics: NfDiagnostic[] = [];
  const failed = (found: readonly NfDiagnostic[]) => ({
    ok: false as const,
    diagnostics: canonicalDiagnostics(found),
  });
  const changedPaths = [...input.units.keys()].sort(compareText);
  const changed = new Set(changedPaths);
  workCount("nf.record-update.changed-units", changedPaths.length);

  const unitAt = (path: string) => input.units.get(path)!;
  const units = withChanges(
    previous.units,
    changedPaths.map((path) => [path, unitAt(path) ?? undefined] as const),
  );
  const unitOf = (path: string) => units.get(path)!;
  const unitRows = splicedUnitRows(previous.record.units, changedPaths, unitAt);
  if (!rosterInvariant(basis, unitRows, (path) => units.get(path)))
    return failed([projectInvariantDiagnostic()]);
  const before = changedPaths.flatMap((path) => previous.units.get(path) ?? []);
  const after = changedPaths.flatMap((path) => unitAt(path) ?? []);

  // Slots: drop the changed units' old slots, then add their new ones. A duplicate is reported
  // where a path-order pass over every unit would meet it second.
  const slotChanges = new Map<string, string | undefined>();
  const ownerOf = (slot: string) =>
    slotChanges.has(slot) ? slotChanges.get(slot) : previous.slots.get(slot);
  for (const prepared of before) {
    for (const [slot] of slotRows(prepared))
      if (ownerOf(slot) === prepared.unit.path) slotChanges.set(slot, undefined);
  }
  for (const prepared of after) {
    const path = prepared.unit.path;
    for (const [slot, localName] of slotRows(prepared)) {
      const owner = ownerOf(slot);
      if (owner === undefined) {
        slotChanges.set(slot, path);
        continue;
      }
      const ownerName =
        compareText(owner, path) > 0
          ? slotRows(unitOf(owner)).find(([other]) => other === slot)?.[1]
          : undefined;
      diagnostics.push(
        ownerName === undefined
          ? qualificationDiagnostic("duplicate-binding", path, localName, { binding: localName })
          : qualificationDiagnostic("duplicate-binding", owner, ownerName, { binding: ownerName }),
      );
    }
  }
  const slots = withChanges(previous.slots, slotChanges);

  // External targets by slot: the changed units' rows are replaced.
  const edges = input.partitionDependencyEdges ?? previous.record.partitionDependencyEdges;
  const edgeSet = new Set(edges.map((edge) => edgeKey(edge.fromPartitionId, edge.toPartitionId)));
  const edgesChanged =
    input.partitionDependencyEdges !== undefined &&
    (edgeSet.size !== previous.record.partitionDependencyEdges.length ||
      previous.record.partitionDependencyEdges.some(
        (edge) => !edgeSet.has(edgeKey(edge.fromPartitionId, edge.toPartitionId)),
      ));
  const freshTargets: NfExternalTargetRowV1[] = [];
  for (const prepared of after) {
    for (const row of prepared.usedExternals) {
      freshTargets.push(externalTargetRow(input, row, diagnostics));
      checkDependencyEdge(basis, edgeSet, row, diagnostics);
    }
  }
  freshTargets.sort(bySlot);
  const replacedTargets = rowsAtSlots(
    previous.record.externalTargets,
    before.flatMap((prepared) => prepared.usedExternals.map((row) => row.localSlot)),
  );
  let externalTargets = previous.record.externalTargets;
  if (edgesChanged || !sameRows(replacedTargets, freshTargets, sameExternalTarget)) {
    const targets = new Map(previous.record.externalTargets.map((row) => [row.slot, row]));
    for (const row of replacedTargets) targets.delete(row.slot);
    if (edgesChanged) {
      // Every retained target is checked against the new edges.
      for (const target of targets.values()) {
        if (edgeSet.has(edgeKey(basis.partitionId, target.target.partitionId))) continue;
        const path = slots.get(target.slot);
        const row =
          path === undefined
            ? undefined
            : unitOf(path).usedExternals.find((used) => used.localSlot === target.slot);
        diagnostics.push(
          row === undefined
            ? projectInvariantDiagnostic()
            : tableDiagnostic(
                "missing-dependency-edge",
                row.importingModulePath,
                row.localName,
                row.localName,
              ),
        );
      }
    }
    for (const row of freshTargets) targets.set(row.slot, row);
    externalTargets = [...targets.values()].sort(bySlot);
  }

  // Host bindings by slot: the changed units' rows are replaced.
  const usedEnvironment = after.flatMap((prepared) => prepared.usedEnvironment);
  const freshBindings = [...input.hostBindings(usedEnvironment)];
  checkHostBindings(
    freshBindings,
    usedEnvironment,
    (path) => unitOf(path).unit.profile,
    diagnostics,
  );
  freshBindings.sort(byBindingKey);
  const replacedSlots = before.flatMap((prepared) =>
    prepared.usedEnvironment.map((row) => row.localSlot),
  );
  let hostBindings = previous.record.hostBindings;
  if (!sameRows(rowsAtSlots(hostBindings, replacedSlots), freshBindings, sameHostBindingV1)) {
    const replaced = new Set(replacedSlots);
    hostBindings = [
      ...previous.record.hostBindings.filter((row) => !replaced.has(row.slot)),
      ...freshBindings,
    ].sort(byBindingKey);
  }

  // Grants: a row is checked when it is new or changed, or its source or target unit changed.
  const callGrants = input.callGrants ?? previous.record.callGrants;
  const previousGrants =
    input.callGrants === undefined
      ? undefined
      : new Map(
          previous.record.callGrants.map((grant) => [bindingKey(grant.from), grantText(grant)]),
        );
  const grants = new Set<string>();
  for (const grant of callGrants) {
    const from = bindingKey(grant.from);
    const recheck =
      changed.has(grant.from.modulePath) ||
      changed.has(grant.to.modulePath) ||
      (previousGrants !== undefined && previousGrants.get(from) !== grantText(grant));
    if (grants.has(from) || (recheck && !grantHeld(grant, (path) => units.get(path))))
      diagnostics.push(grantDiagnostic(grant));
    grants.add(from);
  }

  // Entries: a row is checked when it is new or changed, or its module changed.
  const entries = input.entries ?? previous.record.entries;
  const previousEntries =
    input.entries === undefined
      ? undefined
      : new Map(previous.record.entries.map((entry) => [entry.entryId, entryText(entry)]));
  const entryIds = new Set<string>();
  for (const entry of entries) {
    const recheck =
      changed.has(entry.modulePath) ||
      (previousEntries !== undefined && previousEntries.get(entry.entryId) !== entryText(entry));
    if (entryIds.has(entry.entryId) || (recheck && entryRefused(basis, entry)))
      diagnostics.push(entryDiagnostic(entry));
    entryIds.add(entry.entryId);
  }

  // Initialization: a function of the roster and each unit's dependencies only.
  const structural =
    unitRows.length !== previous.record.units.length ||
    changedPaths.some((path) => {
      const old = previous.units.get(path);
      const next = units.get(path);
      return (
        old === undefined ||
        next === undefined ||
        !sameStrings(old.unit.initDependencies, next.unit.initDependencies)
      );
    });
  const initialization = structural
    ? nfInitializationOrder(
        unitRows.map((row) => row.path),
        (path) => unitOf(path).unit.initDependencies,
        diagnostics,
      )
    : previous.record.initialization;
  if (diagnostics.length > 0) return failed(diagnostics);

  const result = encodedRecord(
    recordValue({
      basis,
      profile: previous.record.profile,
      tables: {
        units: unitRows,
        entries:
          input.entries === undefined
            ? previous.record.entries
            : keptRows(
                entryRows(entries),
                previous.record.entries,
                (row) => row.entryId,
                (left, right) =>
                  left.modulePath === right.modulePath &&
                  left.exportName === right.exportName &&
                  left.callAbi === right.callAbi,
              ),
        externalTargets,
        partitionDependencyEdges:
          input.partitionDependencyEdges === undefined
            ? previous.record.partitionDependencyEdges
            : keptRows(
                edgeRows(edges),
                previous.record.partitionDependencyEdges,
                (row) => edgeKey(row.fromPartitionId, row.toPartitionId),
                () => true,
              ),
        hostBindings,
        callGrants:
          input.callGrants === undefined
            ? previous.record.callGrants
            : keptRows(
                [...callGrants].sort(byGrantSource),
                previous.record.callGrants,
                (row) => bindingKey(row.from),
                (left, right) => grantText(left) === grantText(right),
              ),
      },
      initialization,
      siteRosterId: input.siteRosterId,
      commit: input.commit,
      attachmentHooks: input.attachmentHooks,
    }),
    slots,
    previous.record,
  );
  if (!result.ok) return failed(result.diagnostics);
  if (result.record !== previous.record)
    recordDeltas.set(
      result.record,
      Object.freeze({ previous: new WeakRef(previous.record), changed: changedPaths }),
    );
  return { ...result, units };
}
