/**
 * Host qualification: the record admission bridge and the per-host composition a serving host
 * runs (`qualifyNfRecordForHost`), apart from issuer qualification (`qualification.ts`), so a
 * serving host's closure loads none of the issuer's composition, initializer evaluation or
 * projection modules.
 */
import { isCanonicalId, hashCanonicalId, canonicalBytewiseCompare } from "@karst/crypto";
import { canonicalJsonText } from "@karst/crypto/canonical-json";
import {
  decodeSharedNfExecutionProfile,
  encodeSharedNfExecutionProfile,
  encodeSharedNfExecutionProfileV1,
  declarationLocalNames,
  type LinkedBinding,
  type NfDiagnostic,
  type NfExternalTargetDescriptor,
  type NfRecordView,
  type NfQualificationReason,
  type NormNode,
  type SharedNfExecutionProfile,
  type SharedNfExecutionProfileEncodingV1,
  type DecodedNfUnitV1,
  type InterpreterProfile,
  type NfUnitV1,
  type NfRecordV1,
  type SharedCallGrant,
  type SharedHostBinding,
  moduleStatements,
  deeplyFrozen,
} from "@karst/nf-core";
import { VarDecl } from "@karst/nf-core/nodes";
import { asReleaseImageId, type NfRecordId, type NfUnitId } from "@karst/atlas";
import type { AdmittedNfRecord } from "./admission";
import { profileDescriptorDiagnostic } from "./link-support";
import { deepFreeze } from "./record-view";
import {
  sharedHostRegistrySlot,
  sharedHostBindingKey,
  sharedHostBindingIdentity,
  sharedCallGrantIdentity,
  type SharedHostBindingRegistry,
  type SharedHostRegistrySlot,
} from "./shared-bindings";
import { reuseAssertEnabled, workCount, workTimed } from "@karst/crypto/work";

export const admittedRecords = new WeakMap<AdmittedNfRecord, NfRecordView>();
export const admittedUnitIds = new WeakMap<AdmittedNfRecord, ReadonlyMap<string, NfUnitId>>();
export const admittedEntriesByPath = new WeakMap<
  AdmittedNfRecord,
  ReadonlyMap<string, readonly NfRecordView["entries"][number][]>
>();

export interface AdmittedNfClaimOwnerV1 {
  readonly handle: AdmittedNfRecord;
  /** The NF record id. */
  readonly id: NfRecordId;
  readonly view: NfRecordView;
  /** The record's unit ids by module path. */
  readonly unitIds: ReadonlyMap<string, NfUnitId>;
}

/** Package claim bridge backed by the admission WeakMap, never by handle shape. */
export function admittedNfClaimOwnerV1(
  handle: AdmittedNfRecord,
): AdmittedNfClaimOwnerV1 | undefined {
  const view = admittedRecords.get(handle);
  return view === undefined
    ? undefined
    : Object.freeze({ handle, id: handle.id, view, unitIds: admittedUnitIds.get(handle)! });
}

/**
 * Internal bridge used only by the sole admission path (`admitNfRecordView`). Not
 * package-exported. `view` is `assembleNfRecordView`'s, deep-frozen by construction; nothing is
 * cloned or walked. Under `KARST_REUSE_ASSERT=assert` a view that is not deep-frozen throws.
 */
export function retainAdmittedNfRecord(
  id: NfRecordId,
  view: NfRecordView,
  units: NfRecordV1["units"],
): AdmittedNfRecord {
  if (reuseAssertEnabled() && !deeplyFrozen(view))
    throw new Error("an admitted NF record view is not deep-frozen (KARST_REUSE_ASSERT)");
  const handle = Object.freeze({ id }) as AdmittedNfRecord;
  admittedRecords.set(handle, view);
  admittedUnitIds.set(handle, new Map(units.map((unit) => [unit.path, unit.unitId])));
  const entriesByPath = new Map<string, NfRecordView["entries"][number][]>();
  for (const entry of view.entries) {
    const entries = entriesByPath.get(entry.target.modulePath);
    if (entries === undefined) entriesByPath.set(entry.target.modulePath, [entry]);
    else entries.push(entry);
  }
  admittedEntriesByPath.set(
    handle,
    new Map([...entriesByPath].map(([path, entries]) => [path, Object.freeze(entries)])),
  );
  return handle;
}

export function qualificationDiagnostic(
  reason: NfQualificationReason,
  modulePath?: string,
  localName?: string,
  detail: Readonly<Record<string, unknown>> = {},
): NfDiagnostic {
  return Object.freeze({
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
    fault: "user" as const,
    reason,
    ...(modulePath === undefined ? {} : { modulePath }),
    ...(localName === undefined ? {} : { localName }),
    repair: Object.freeze({
      id: "choose-supported-execution-profile",
      params: Object.freeze({ reason, ...detail }),
    }),
  });
}

export function forgedHandleDiagnostic(): NfDiagnostic {
  const reason = "project-envelope-mismatch" as const;
  return Object.freeze({
    code: "KST_ADMISSION_ARTIFACT_MISMATCH" as const,
    fault: "system" as const,
    reason,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason }),
    }),
  });
}

export function compareText(left: string, right: string): number {
  return canonicalBytewiseCompare(left, right);
}

function diagnosticKey(diagnostic: NfDiagnostic): string {
  return JSON.stringify([
    diagnostic.code,
    diagnostic.modulePath ?? "",
    diagnostic.localName ?? "",
    diagnostic.reason,
    diagnostic.repair.params,
  ]);
}

export function canonicalDiagnostics(
  diagnostics: readonly NfDiagnostic[],
): readonly NfDiagnostic[] {
  const unique = new Map<string, NfDiagnostic>();
  for (const diagnostic of diagnostics) unique.set(diagnosticKey(diagnostic), diagnostic);
  return Object.freeze(
    [...unique.values()].sort((left, right) => {
      for (const [a, b] of [
        [left.modulePath ?? "", right.modulePath ?? ""],
        [left.localName ?? "", right.localName ?? ""],
        [left.reason, right.reason],
        [left.code, right.code],
        [diagnosticKey(left), diagnosticKey(right)],
      ] as const) {
        const order = compareText(a, b);
        if (order !== 0) return order;
      }
      return 0;
    }),
  );
}

export function sameKeys(value: object, expected: readonly string[]): boolean {
  return (
    Object.keys(value).sort(compareText).join("\0") === [...expected].sort(compareText).join("\0")
  );
}

function ownDataRecordSnapshot(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  try {
    if (Array.isArray(value)) return undefined;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const snapshot: Record<string, unknown> = Object.create(null);
    for (const key of Reflect.ownKeys(descriptors)) {
      if (typeof key !== "string") return undefined;
      const descriptor = descriptors[key];
      if (descriptor === undefined || !("value" in descriptor)) return undefined;
      snapshot[key] = descriptor.value;
    }
    return Object.freeze(snapshot);
  } catch {
    return undefined;
  }
}

export function ownDataSnapshot(
  value: unknown,
  expectedKeys: readonly string[],
): Readonly<Record<string, unknown>> | undefined {
  const snapshot = ownDataRecordSnapshot(value);
  return snapshot !== undefined && sameKeys(snapshot, expectedKeys) ? snapshot : undefined;
}

export function bindingKey(modulePath: string, localName: string): string {
  return `${modulePath}\0${localName}`;
}

function targetKey(descriptor: NfExternalTargetDescriptor): string {
  const target = descriptor.target;
  return JSON.stringify([
    target.kind,
    target.kind === "external-image" ? target.releaseImageId : "",
    target.partitionId,
    descriptor.exportName,
    descriptor.callAbi,
  ]);
}

/** External ABIs a shared execution admits: exact calls, and live values. */
const SHARED_EXTERNAL_ABIS: ReadonlySet<string> = new Set(["linked-call/1", "live-value/1"]);

function targetDescriptorSnapshot(
  value: unknown,
  admittedAbis: ReadonlySet<string>,
): NfExternalTargetDescriptor | undefined {
  const descriptor = ownDataSnapshot(value, ["callAbi", "exportName", "target"]);
  if (
    descriptor === undefined ||
    typeof descriptor.exportName !== "string" ||
    descriptor.exportName.length === 0 ||
    typeof descriptor.callAbi !== "string" ||
    !admittedAbis.has(descriptor.callAbi)
  ) {
    return undefined;
  }
  const target = ownDataRecordSnapshot(descriptor.target);
  if (target === undefined) return undefined;
  if (target.kind === "same-image" && sameKeys(target, ["kind", "partitionId"])) {
    if (typeof target.partitionId !== "string" || target.partitionId.length === 0) return undefined;
    return deepFreeze({
      target: {
        kind: target.kind,
        partitionId: target.partitionId,
      },
      exportName: descriptor.exportName,
      callAbi: descriptor.callAbi,
    }) as NfExternalTargetDescriptor;
  }
  if (
    target.kind === "external-image" &&
    sameKeys(target, ["kind", "partitionId", "releaseImageId"])
  ) {
    if (
      typeof target.partitionId !== "string" ||
      target.partitionId.length === 0 ||
      typeof target.releaseImageId !== "string" ||
      !isCanonicalId("b3:", target.releaseImageId)
    )
      return undefined;
    return deepFreeze({
      target: {
        kind: target.kind,
        releaseImageId: asReleaseImageId(target.releaseImageId),
        partitionId: target.partitionId,
      },
      exportName: descriptor.exportName,
      callAbi: descriptor.callAbi,
    }) as NfExternalTargetDescriptor;
  }
  return undefined;
}

function descriptorForBinding(
  binding: Extract<LinkedBinding, { kind: "external-export" }>,
): NfExternalTargetDescriptor {
  return {
    target: binding.target,
    exportName: binding.exportName,
    callAbi: binding.callAbi,
  };
}

/** The typed repair for a refused program server form. */
export const SERVER_FORM_REPLACEMENT = "top-level-use-server-function";
/**
 * The typed repair for an application client's Router action declared in a component body: only a
 * module-level `const run = action(save)` binds a managed action. An inline
 * `useAction(action(save))` is Router's own action over the plain stub.
 */
export const MODULE_SCOPE_ACTION_REPLACEMENT = "declare-action-at-module-scope";

/**
 * KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-server-form` for one refused program server form. The
 * program linked view raises it for an inline `"use server"` site inside a
 * core action or Router declaration before the link roster checks, which
 * would otherwise attribute the site's server imports to the client
 * projection; strict-profile modules raise it for every inline site.
 */
export function serverFormDiagnostic(
  modulePath: string,
  node: NormNode,
  localName?: string,
  replacement: string = SERVER_FORM_REPLACEMENT,
): NfDiagnostic {
  return qualificationDiagnostic("unsupported-server-form", modulePath, localName, {
    kind: node.kind,
    nodeId: node.id,
    replacement,
  });
}

declare const sharedExecutionBrand: unique symbol;
export interface QualifiedSharedNfExecution {
  readonly recordId: NfRecordId;
  readonly executionId: string;
  readonly profileId: "unified-interpreter/v1";
  readonly projection: "client" | "server";
  readonly [sharedExecutionBrand]: true;
}
export type SharedNfQualificationResult =
  | { readonly ok: true; readonly execution: QualifiedSharedNfExecution }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };
interface SharedSlot {
  readonly view: NfRecordView;
  readonly profile: SharedNfExecutionProfile;
  readonly targets: readonly NfExternalTargetDescriptor[];
  readonly hostRegistry: SharedHostBindingRegistry;
}
export const sharedExecutions = new WeakMap<QualifiedSharedNfExecution, SharedSlot>();
export function sharedNfExecutionSlotOf(
  execution: QualifiedSharedNfExecution,
): SharedSlot | undefined {
  return sharedExecutions.get(execution);
}

/**
 * `executionId = b3(JSON[recordId, profileDigest, targets])`, where `profileDigest` hashes the
 * execution profile's codec bytes: hosts and the issuer mint the same one.
 */
export function sharedExecutionId(
  recordId: NfRecordId,
  profileDigest: string,
  targets: readonly NfExternalTargetDescriptor[],
): string {
  return hashCanonicalId(
    "b3:",
    new TextEncoder().encode(JSON.stringify([recordId, profileDigest, targets])),
  );
}

function mintSharedExecution(
  recordId: NfRecordId,
  view: NfRecordView,
  execution: ExecutionProfileV1,
  targets: readonly NfExternalTargetDescriptor[],
  hostRegistry: SharedHostBindingRegistry,
): QualifiedSharedNfExecution {
  const { profile } = execution;
  const qualified = Object.freeze({
    recordId,
    executionId: sharedExecutionId(recordId, execution.digest, targets),
    profileId: profile.id,
    projection: profile.projection,
  }) as QualifiedSharedNfExecution;
  sharedExecutions.set(qualified, Object.freeze({ view, profile, targets, hostRegistry }));
  return qualified;
}

/** The execution profile a record and its units' module profiles (in roster order) commit. */
export function executionProfileInput(
  record: NfRecordV1,
  modules: readonly InterpreterProfile[],
): SharedNfExecutionProfile {
  return {
    ...record.profile,
    modules: record.units.map(({ path }, index) => ({
      modulePath: path,
      profile: modules[index]!,
    })),
    hostBindings: record.hostBindings,
    callGrants: record.callGrants,
  };
}

/**
 * One record's execution profile and the digest of its codec bytes: functions of the profile input
 * (the record's profile header, its units' module profiles in roster order, its host bindings and
 * call grants), so a successor with the same input reuses them.
 */
export interface ExecutionProfileV1 {
  /** The codec bytes and the profile they decode to. */
  readonly encoding: SharedNfExecutionProfileEncodingV1;
  readonly profile: SharedNfExecutionProfile;
  readonly digest: string;
}

/**
 * The profile `record` and `modules` commit, encoded, and its digest; undefined when the input does
 * not encode. Rows equal to `previous`'s keep their bytes and decoded value
 * (`encodeSharedNfExecutionProfileV1`), so a roster or binding change encodes only the changed
 * rows. Under `KARST_REUSE_ASSERT=assert` that encoding must equal a cold one, else this throws.
 */
export function executionProfileV1(
  record: NfRecordV1,
  modules: readonly InterpreterProfile[],
  previous?: ExecutionProfileV1,
): ExecutionProfileV1 | undefined {
  const input = executionProfileInput(record, modules);
  let encoding: SharedNfExecutionProfileEncodingV1;
  try {
    encoding = encodeSharedNfExecutionProfileV1(input, previous?.encoding);
  } catch {
    return undefined;
  }
  if (previous !== undefined && reuseAssertEnabled()) {
    const cold = encodeSharedNfExecutionProfile(input);
    if (
      !sameBytes(cold, encoding.bytes) ||
      canonicalJsonText(decodeSharedNfExecutionProfile(cold)) !==
        canonicalJsonText(encoding.profile)
    )
      throw new Error(
        "an execution profile encoded from its predecessor's rows differs from a cold encoding (KARST_REUSE_ASSERT)",
      );
  }
  return Object.freeze({
    encoding,
    profile: encoding.profile,
    digest: hashCanonicalId("b3:", encoding.bytes),
  });
}

export function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1)
    if (left[index] !== right[index]) return false;
  return true;
}

/** The view's distinct external targets, in `targetKey` order: execution-id material. */
export function viewExecutionTargets(
  view: NfRecordView,
  diagnostics: NfDiagnostic[],
): readonly NfExternalTargetDescriptor[] {
  const targets = new Map<string, NfExternalTargetDescriptor>();
  for (const binding of view.bindings) {
    if (binding.kind !== "external-export") continue;
    const snapshot = targetDescriptorSnapshot(descriptorForBinding(binding), SHARED_EXTERNAL_ABIS);
    if (snapshot === undefined) {
      diagnostics.push(
        qualificationDiagnostic(
          "unsupported-external-binding",
          binding.from.modulePath,
          binding.from.localName,
          { binding: binding.from.localName },
        ),
      );
    } else {
      targets.set(targetKey(snapshot), snapshot);
    }
  }
  return Object.freeze(
    [...targets]
      .sort(([left], [right]) => compareText(left, right))
      .map(([, descriptor]) => descriptor),
  );
}

// ── Host qualification ──────────────
//
// A receiving host qualifies only the facts it alone can see: each unit's environment rows against
// the record's host bindings and its installed registry, strict-to-relaxed calls against the
// record's grants and the grants it holds, and external slots against the external-target
// posture; record-level composition then checks unused bindings or grants. Checks that read the
// record and units alone (syntax, kinds, JSX confidence, ambient references, initializer
// evaluation, projection ownership, cycles, the entry roster, initialization coverage, the
// profile) are issuer facts: the issuer's `qualifyNfRecordAtIssuer` ran them for the same record id.

/** One binding the host checks: an environment slot or a cell of another module. */
export type HostCheckedBinding =
  | { readonly kind: "environment"; readonly local: string; readonly slot: string }
  | {
      readonly kind: "internal-cell";
      readonly local: string;
      readonly to: { readonly modulePath: string; readonly localName: string };
    }
  | { readonly kind: "external-export" };

/** Host-binding and grant tables of one profile or NF record, keyed for lookup. */
export interface HostAuthorityTables {
  /** By `sharedHostBindingKey`. */
  readonly bindings: ReadonlyMap<string, SharedHostBinding>;
  /** By `bindingKey` of the grant's `from`. */
  readonly grants: ReadonlyMap<string, SharedCallGrant>;
}

export function hostAuthorityTables(
  rows: Pick<SharedNfExecutionProfile, "hostBindings" | "callGrants">,
): HostAuthorityTables {
  return {
    bindings: new Map(rows.hostBindings.map((row) => [sharedHostBindingKey(row), row])),
    grants: new Map(
      rows.callGrants.map((row) => [bindingKey(row.from.modulePath, row.from.localName), row]),
    ),
  };
}

/** A strict module's binding to another module's cell; whether it needs a grant depends on the target. */
interface StrictCellEdge {
  readonly local: string;
  readonly to: { readonly modulePath: string; readonly localName: string };
  /** The profile's or record's grant from this binding, if any. */
  readonly grant: SharedCallGrant | undefined;
  /** Whether the host holds that grant. */
  readonly held: boolean;
}

export interface HostModuleFacts {
  readonly path: string;
  readonly profile: InterpreterProfile;
  /** `sharedHostBindingKey`s of the host bindings this module's environment rows use. */
  readonly usedBindings: readonly string[];
  readonly strictEdges: readonly StrictCellEdge[];
  /** The statements the partition keeps: a strict importer's call target is read from them. */
  readonly body: readonly NormNode[];
}

/**
 * Per-module host-binding checks: each environment row has a host binding of the module's profile
 * that the host installed with the same identity and that names the row's specifier and export
 * (strict rows only through the strict data adapter). Strict edges to other modules are collected
 * with their grant for `composeHostAuthority`.
 */
export function qualifyHostModule(
  module: {
    readonly path: string;
    readonly profile: InterpreterProfile;
    readonly bindings: readonly HostCheckedBinding[];
    readonly requirement: (
      slot: string,
    ) => { readonly specifier: string; readonly importedName: string } | undefined;
    readonly body: readonly NormNode[];
  },
  tables: HostAuthorityTables,
  registry: SharedHostRegistrySlot,
  diagnostics: NfDiagnostic[],
): HostModuleFacts {
  const usedBindings: string[] = [];
  const strictEdges: StrictCellEdge[] = [];
  for (const binding of module.bindings) {
    if (binding.kind === "environment") {
      const key = sharedHostBindingKey({ slot: binding.slot, profile: module.profile });
      const row = tables.bindings.get(key);
      const requirement = module.requirement(binding.slot);
      usedBindings.push(key);
      if (row !== undefined && registry.identities.get(key) !== sharedHostBindingIdentity(row)) {
        diagnostics.push(
          qualificationDiagnostic("unsupported-external-binding", undefined, undefined, {
            binding: row.slot,
            kind: "host-registry",
          }),
        );
      }
      if (
        row === undefined ||
        row.exportName !== requirement?.importedName ||
        row.specifier !== requirement.specifier ||
        (module.profile === "strict" &&
          (row.operation === "live" || row.adapter !== "strict-data/v1"))
      ) {
        diagnostics.push(
          qualificationDiagnostic("unsupported-external-binding", module.path, binding.local, {
            binding: binding.slot,
            kind: "host-registry",
          }),
        );
      }
    } else if (
      binding.kind === "internal-cell" &&
      module.profile === "strict" &&
      binding.to.modulePath !== module.path
    ) {
      const grant = tables.grants.get(bindingKey(module.path, binding.local));
      strictEdges.push({
        local: binding.local,
        to: binding.to,
        grant,
        held: grant !== undefined && registry.grantIdentities.has(sharedCallGrantIdentity(grant)),
      });
    }
  }
  return {
    path: module.path,
    profile: module.profile,
    usedBindings,
    strictEdges,
    body: module.body,
  };
}

/**
 * Record-level host-binding checks: a strict module may bind a relaxed module's component never,
 * and its callable only through a held grant from exactly that binding to exactly that
 * declaration. Ordinary data is checked dynamically and copied/frozen. Every host binding and
 * grant of the profile or record must be used.
 */
function composeHostAuthority(
  modules: readonly HostModuleFacts[],
  rows: Pick<SharedNfExecutionProfile, "hostBindings" | "callGrants">,
  diagnostics: NfDiagnostic[],
): void {
  const byPath = new Map(modules.map((module) => [module.path, module]));
  const usedBindings = new Set<string>();
  for (const module of modules) for (const key of module.usedBindings) usedBindings.add(key);
  hostAuthorityRefusals(
    modules.filter((module) => module.strictEdges.length > 0),
    (path) => byPath.get(path),
    usedBindings,
    rows,
    diagnostics,
  );
}

/** `composeHostAuthority` over the modules with strict edges, a module lookup and the used bindings. */
export function hostAuthorityRefusals(
  strict: Iterable<HostModuleFacts>,
  moduleAt: (path: string) => HostModuleFacts | undefined,
  usedBindings: ReadonlySet<string>,
  rows: Pick<SharedNfExecutionProfile, "hostBindings" | "callGrants">,
  diagnostics: NfDiagnostic[],
): void {
  const usedGrants = new Set<string>();
  for (const module of strict) {
    for (const edge of module.strictEdges) {
      const target = moduleAt(edge.to.modulePath);
      if (target?.profile !== "relaxed") continue;
      const node = target.body.find((statement) =>
        declarationLocalNames(statement).includes(edge.to.localName),
      );
      const init = node !== undefined && VarDecl.is(node) ? VarDecl.init(node) : undefined;
      const callable =
        node?.kind === "FuncDecl" || init?.kind === "Arrow" || init?.kind === "FunctionExpr";
      if (node?.kind === "ComponentDecl")
        diagnostics.push(
          qualificationDiagnostic("unsupported-external-binding", module.path, edge.local, {
            binding: edge.local,
            kind: "strict-component-binding",
          }),
        );
      if (!callable) continue;
      usedGrants.add(bindingKey(module.path, edge.local));
      const grant = edge.grant;
      if (
        grant === undefined ||
        grant.to.modulePath !== edge.to.modulePath ||
        grant.to.localName !== edge.to.localName ||
        grant.targetNodeId !== node?.id ||
        !edge.held
      ) {
        diagnostics.push(
          qualificationDiagnostic("unsupported-external-binding", module.path, edge.local, {
            binding: edge.local,
            kind: "strict-call-grant",
          }),
        );
      }
    }
  }
  for (const row of rows.hostBindings)
    if (!usedBindings.has(sharedHostBindingKey(row)))
      diagnostics.push(
        qualificationDiagnostic("unsupported-external-binding", undefined, undefined, {
          binding: row.slot,
          kind: "unused-host-binding",
        }),
      );
  for (const row of rows.callGrants)
    if (!usedGrants.has(bindingKey(row.from.modulePath, row.from.localName)))
      diagnostics.push(
        qualificationDiagnostic(
          "unsupported-external-binding",
          row.from.modulePath,
          row.from.localName,
          { kind: "unused-call-grant" },
        ),
      );
}

/**
 * One record's host tables against one host registry: the rows host qualification reads, keyed for
 * lookup, and `rows`, for each row key the text of everything a unit's facts read from that row.
 * Row keys: `e` + `sharedHostBindingKey` (the record's binding identity and the registry's), `g` +
 * the `bindingKey` of a grant's `from` (its identity and whether the registry holds it), `x` + an
 * external slot (its call ABI and target kind). A successor whose texts are equal keeps the tables
 * object, so its unit facts are reused without comparing rows.
 */
interface HostTables extends HostAuthorityTables {
  readonly externalTargets: ReadonlyMap<string, NfRecordV1["externalTargets"][number]>;
  readonly rows: ReadonlyMap<string, string>;
}

function hostTablesOf(record: NfRecordV1, registry: SharedHostRegistrySlot): HostTables {
  const authority = hostAuthorityTables(record);
  const externalTargets = new Map(record.externalTargets.map((row) => [row.slot, row]));
  const rows = new Map<string, string>();
  for (const key of new Set([...authority.bindings.keys(), ...registry.identities.keys()])) {
    const row = authority.bindings.get(key);
    rows.set(
      `e${key}`,
      JSON.stringify([
        row === undefined ? null : sharedHostBindingIdentity(row),
        registry.identities.get(key) ?? null,
      ]),
    );
  }
  for (const [key, grant] of authority.grants) {
    const identity = sharedCallGrantIdentity(grant);
    rows.set(`g${key}`, JSON.stringify([identity, registry.grantIdentities.has(identity)]));
  }
  for (const [slot, row] of externalTargets)
    rows.set(`x${slot}`, JSON.stringify([row.callAbi, row.target.kind]));
  return { ...authority, externalTargets, rows };
}

function sameRows(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>): boolean {
  if (left.size !== right.size) return false;
  for (const [key, text] of left) if (right.get(key) !== text) return false;
  return true;
}

/** Row keys whose text differs between two tables, or that only one of them has. */
function changedRows(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  const changed = new Set<string>();
  for (const [key, text] of left) if (right.get(key) !== text) changed.add(key);
  for (const key of right.keys()) if (!left.has(key)) changed.add(key);
  return changed;
}

/**
 * The row keys (`HostTables.rows`) one unit's host qualification reads: each environment row's host
 * binding of the unit's profile, each strict binding to another module's cell's grant, and each
 * external slot's target. Its module profile and body are the unit's own content.
 */
function unitRowKeys(unit: NfUnitV1): readonly string[] {
  const keys: string[] = [];
  for (const binding of unit.bindings) {
    if (binding.kind === "environment") {
      keys.push(`e${sharedHostBindingKey({ slot: binding.slot, profile: unit.profile })}`);
    } else if (binding.kind === "internal-cell") {
      if (unit.profile === "strict" && binding.to.modulePath !== unit.path)
        keys.push(`g${bindingKey(unit.path, binding.local)}`);
    } else {
      keys.push(`x${binding.slot}`);
    }
  }
  return keys;
}

type HostUnitQualification =
  | { readonly ok: true; readonly host: HostModuleFacts }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

/**
 * Qualify one unit against the host tables and the host's registry. Reads no other unit, so its
 * cost is the unit's binding rows.
 */
function qualifyHostUnit(
  decoded: DecodedNfUnitV1,
  tables: HostTables,
  registry: SharedHostRegistrySlot,
): HostUnitQualification {
  const { unit, node } = decoded;
  const statements = moduleStatements(node);
  const body = unit.body.map((index) => statements[index]);
  if (body.some((statement) => statement === undefined))
    return { ok: false, diagnostics: Object.freeze([forgedHandleDiagnostic()]) };
  const diagnostics: NfDiagnostic[] = [];
  const environment = new Map(unit.environment.map((row) => [row.localSlot, row]));
  const host = qualifyHostModule(
    {
      path: unit.path,
      profile: unit.profile,
      bindings: unit.bindings,
      requirement: (slot) => environment.get(slot),
      body: body as NormNode[],
    },
    tables,
    registry,
    diagnostics,
  );
  for (const binding of unit.bindings) {
    if (binding.kind !== "external-export") continue;
    const row = tables.externalTargets.get(binding.slot);
    if (row === undefined || !SHARED_EXTERNAL_ABIS.has(row.callAbi)) {
      diagnostics.push(
        qualificationDiagnostic("unsupported-external-binding", unit.path, binding.local, {
          binding: binding.local,
        }),
      );
    }
  }
  if (diagnostics.length > 0) return { ok: false, diagnostics: canonicalDiagnostics(diagnostics) };
  return { ok: true, host };
}

/** One unit's host facts and the tables they were last found to hold against. */
interface HostUnitFacts {
  tables: HostTables;
  /** `unitRowKeys`. */
  readonly rows: readonly string[];
  readonly host: HostModuleFacts;
}

interface HostUnitEntry {
  /** The store generation of the last qualification that named the unit. */
  generation: number;
  facts?: HostUnitFacts;
  value?: unknown;
}

interface HostStoreSlot {
  generation: number;
  readonly units: Map<string, HostUnitEntry>;
  /** The tables of the last qualification. */
  tables?: HostTables;
}
const hostStores = new WeakMap<object, HostStoreSlot>();

/**
 * Generations a store keeps a unit: it drops a unit that none of the last 3 qualifications named,
 * neither in its record nor in the record it succeeded (`previous`), which covers a running record,
 * an open preview and the release that follows it.
 */
const HOST_STORE_GENERATIONS = 3;

declare const hostUnitStoreBrand: unique symbol;
/**
 * One host's units by unit id: each unit's host facts with the record rows they read, and the
 * value the host keeps with the unit (`keepNfHostUnitValue`). A unit id names its content, so a
 * unit qualified for one record (a preview) is found again for another (its release). Opaque.
 */
export interface NfHostUnitStore<T> {
  readonly [hostUnitStoreBrand]: T;
}

export function createNfHostUnitStore<T = never>(): NfHostUnitStore<T> {
  const store = Object.freeze({}) as NfHostUnitStore<T>;
  hostStores.set(store, { generation: 0, units: new Map() });
  return store;
}

/** The value the host keeps with `unitId` in `store`, while the store holds the unit. */
export function nfHostUnitValue<T>(store: NfHostUnitStore<T>, unitId: string): T | undefined {
  return hostStores.get(store)?.units.get(unitId)?.value as T | undefined;
}

/** Keep `value` with `unitId`; the store holds it as long as the unit's facts. */
export function keepNfHostUnitValue<T>(store: NfHostUnitStore<T>, unitId: string, value: T): void {
  const slot = hostStores.get(store);
  if (slot === undefined) throw new TypeError("forged host unit store");
  const entry = slot.units.get(unitId);
  if (entry === undefined) slot.units.set(unitId, { generation: slot.generation, value });
  else entry.value = value;
}

export interface NfRecordHostQualificationRequest<T> {
  readonly store: NfHostUnitStore<T>;
  /** The view admitted from `record` over `units`. */
  readonly admitted: AdmittedNfRecord;
  readonly record: NfRecordV1;
  /** The units `admitted` was assembled from, by path. */
  readonly units: ReadonlyMap<string, DecodedNfUnitV1>;
  readonly hostRegistry: SharedHostBindingRegistry;
  /** The execution this host composed with `store` for the record it runs. */
  readonly previous?: QualifiedSharedNfExecution;
}

/** What a host composition reused and built, retained per execution for a successor's `previous`. */
interface HostCompositionSlot {
  readonly store: HostStoreSlot;
  readonly units: NfRecordV1["units"];
  readonly tables: HostTables;
  /** Canonical JSON of the record's profile header. */
  readonly header: string;
  /** Module profiles in roster order. */
  readonly profiles: readonly InterpreterProfile[];
  readonly execution: ExecutionProfileV1;
}
const hostCompositions = new WeakMap<QualifiedSharedNfExecution, HostCompositionSlot>();

/**
 * Qualify a received record for this host and compose its execution. Its `executionId` is the one
 * the issuer composes for the same record.
 *
 * The host checks only what reads its own values: each unit's environment rows against the
 * record's host bindings and its installed registry, strict-to-relaxed calls against the record's
 * grants and the grants it holds, external slots against the external-target posture, and the
 * record-level use of every binding and grant (`composeHostAuthority`). The record checks that read
 * the record and units alone (cycles, entry roster, initialization coverage, profile) are the
 * issuer's, for the same record id.
 *
 * A unit's facts are kept in `store` by unit id, with the row keys they read; they are reused
 * while those rows' texts are unchanged (`HostTables`), so only new units and the units consuming
 * a changed binding, grant or external target are qualified again. The execution profile and its
 * digest are `previous`'s while its header, roster, module profiles and tables are unchanged;
 * otherwise only the profile rows that differ from `previous`'s are encoded. Under
 * `KARST_REUSE_ASSERT=assert` the composition is also derived without the store and `previous`,
 * and a different result throws. Counts `nf.qualify-unit-host.checked` and `.reused`,
 * and `nf.consumed-key.computed` (units whose rows were read: qualified or compared).
 */
export function qualifyNfRecordForHost<T>(
  request: NfRecordHostQualificationRequest<T>,
): SharedNfQualificationResult {
  workCount("nf.compose-shared.units", request.record.units.length);
  return workTimed("nf.compose-shared", () => qualifyRecordForHost(request));
}

function qualifyRecordForHost<T>(
  request: NfRecordHostQualificationRequest<T>,
): SharedNfQualificationResult {
  const { record, units } = request;
  const view = admittedRecords.get(request.admitted);
  const registry = sharedHostRegistrySlot(request.hostRegistry);
  const store = hostStores.get(request.store);
  if (
    view === undefined ||
    registry === undefined ||
    store === undefined ||
    view.modules.length !== record.units.length ||
    view.abi !== record.linkingAbi ||
    view.partition.partitionId !== record.partitionId ||
    view.partition.projection !== record.projection
  )
    return forgedResult();
  // The view was assembled from exactly these units, in roster order.
  for (const [index, { path }] of record.units.entries()) {
    if (
      view.modules[index]!.path !== path ||
      view.project.files[index]?.module !== units.get(path)?.node
    )
      return forgedResult();
  }
  const held = request.previous === undefined ? undefined : hostCompositions.get(request.previous);
  const prior = held?.store === store ? held : undefined;
  let tables = hostTablesOf(record, registry);
  // Equal rows keep the tables object of the running composition or the store's last one.
  for (const kept of [prior?.tables, store.tables])
    if (kept !== undefined && sameRows(kept.rows, tables.rows)) {
      tables = kept;
      break;
    }
  store.tables = tables;

  const generation = ++store.generation;
  const diffs = new Map<HostTables, ReadonlySet<string>>();
  const hosts: HostModuleFacts[] = [];
  const diagnostics: NfDiagnostic[] = [];
  let checked = 0;
  let compared = 0;
  for (const { path, unitId } of record.units) {
    let entry = store.units.get(unitId);
    if (entry === undefined) {
      entry = { generation };
      store.units.set(unitId, entry);
    } else {
      entry.generation = generation;
    }
    let facts = entry.facts;
    if (facts !== undefined && facts.tables !== tables) {
      let changed = diffs.get(facts.tables);
      if (changed === undefined) {
        changed = changedRows(facts.tables.rows, tables.rows);
        diffs.set(facts.tables, changed);
      }
      if (facts.rows.some((key) => changed.has(key))) {
        facts = undefined;
      } else {
        facts.tables = tables;
        compared += 1;
      }
    }
    if (facts === undefined) {
      checked += 1;
      const decoded = units.get(path)!;
      const qualified = qualifyHostUnit(decoded, tables, registry);
      if (!qualified.ok) {
        diagnostics.push(...qualified.diagnostics);
        continue;
      }
      facts = { tables, rows: unitRowKeys(decoded.unit), host: qualified.host };
      entry.facts = facts;
    }
    hosts.push(facts.host);
  }
  if (prior !== undefined)
    for (const { unitId } of prior.units) {
      const entry = store.units.get(unitId);
      if (entry !== undefined) entry.generation = generation;
    }
  if (store.units.size > record.units.length)
    for (const [unitId, entry] of store.units)
      if (entry.generation <= generation - HOST_STORE_GENERATIONS) store.units.delete(unitId);
  workCount("nf.qualify-unit-host.checked", checked);
  workCount("nf.qualify-unit-host.reused", record.units.length - checked);
  workCount("nf.consumed-key.computed", checked + compared);
  if (diagnostics.length > 0) return { ok: false, diagnostics: canonicalDiagnostics(diagnostics) };

  const header = canonicalJsonText(record.profile);
  const profiles = hosts.map((host) => host.profile);
  const reusable =
    prior !== undefined &&
    prior.tables === tables &&
    prior.header === header &&
    prior.units.length === record.units.length &&
    record.units.every(
      ({ path }, index) =>
        prior.units[index]!.path === path && prior.profiles[index] === profiles[index],
    );
  const execution = reusable
    ? prior.execution
    : executionProfileV1(record, profiles, held?.execution);
  if (execution === undefined)
    return { ok: false, diagnostics: Object.freeze([profileDescriptorDiagnostic()]) };
  const composed = composeHostExecution(view, record, hosts);
  if (reuseAssertEnabled()) auditHostQualification(request, view, registry, execution, composed);
  if (!composed.ok) return composed;
  const qualified = mintSharedExecution(
    request.admitted.id,
    view,
    execution,
    composed.targets,
    request.hostRegistry,
  );
  hostCompositions.set(
    qualified,
    Object.freeze({ store, units: record.units, tables, header, profiles, execution }),
  );
  return { ok: true, execution: qualified };
}

function forgedResult(): SharedNfQualificationResult {
  return { ok: false, diagnostics: Object.freeze([forgedHandleDiagnostic()]) };
}

/** The record-level host checks over the units' facts, and the view's targets. */
function composeHostExecution(
  view: NfRecordView,
  record: NfRecordV1,
  hosts: readonly HostModuleFacts[],
):
  | { readonly ok: true; readonly targets: readonly NfExternalTargetDescriptor[] }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] } {
  const diagnostics: NfDiagnostic[] = [];
  composeHostAuthority(hosts, record, diagnostics);
  const targets = viewExecutionTargets(view, diagnostics);
  if (diagnostics.length > 0) return { ok: false, diagnostics: canonicalDiagnostics(diagnostics) };
  return { ok: true, targets };
}

/**
 * `KARST_REUSE_ASSERT=assert`: qualify every unit and build the profile again, without the store
 * or `previous`, and throw when the result differs from the composed one.
 */
function auditHostQualification<T>(
  request: NfRecordHostQualificationRequest<T>,
  view: NfRecordView,
  registry: SharedHostRegistrySlot,
  execution: ExecutionProfileV1,
  composed: ReturnType<typeof composeHostExecution>,
): void {
  const { record } = request;
  const tables = hostTablesOf(record, registry);
  const hosts: HostModuleFacts[] = [];
  const diagnostics: NfDiagnostic[] = [];
  for (const { path } of record.units) {
    const qualified = qualifyHostUnit(request.units.get(path)!, tables, registry);
    if (qualified.ok) hosts.push(qualified.host);
    else diagnostics.push(...qualified.diagnostics);
  }
  const fresh =
    diagnostics.length > 0
      ? { ok: false as const, diagnostics: canonicalDiagnostics(diagnostics) }
      : composeHostExecution(view, record, hosts);
  const freshDigest =
    diagnostics.length > 0
      ? undefined
      : executionProfileV1(
          record,
          hosts.map((host) => host.profile),
        )?.digest;
  const text = (result: ReturnType<typeof composeHostExecution>, digest: string | undefined) =>
    JSON.stringify(
      result.ok
        ? [sharedExecutionId(request.admitted.id, digest!, result.targets)]
        : result.diagnostics,
    );
  if (text(fresh, freshDigest) !== text(composed, execution.digest))
    throw new Error(
      "host qualification from the unit store differs from a fresh qualification (KARST_REUSE_ASSERT)",
    );
}
