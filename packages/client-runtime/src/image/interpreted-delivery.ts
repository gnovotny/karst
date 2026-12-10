// Interpreted client delivery.
//
// Problem: interpreted modules have no per-slot JavaScript. A browser receives an NF record
// and its units as data and installs them through `installInterpreterInstance`; nothing imports
// them as modules.
//
// Example: the page runs record A {main: u1, view: u2}. Release B names record B {main: u1,
// view: u3}. The page asks for B against A and receives B's record plus u3; u1 comes from what it
// retained when it installed A. Only the `view` slots re-land, in the same transaction as B's ESM
// patch.
//
// This module owns what the page retains: per client store, the last installed records and their
// decoded units by id, each a unit value and its module node (no wire module), which a unit delta
// is applied to. Bytes read from a content URL are verified against their id once; a successor
// message the issuer answered is keyed by the issuer's ids (`docs/specs/nf-ir.md#linking`).

import {
  decodeNfRecordV1,
  decodeNfSuccessorV1,
  decodeNfUnitV1,
  NfUnitError,
  nfRecordRootRefsV1,
  nfUnitDiagnostic,
  type DecodedNfSuccessorV1,
  type DecodedNfUnitV1,
  type NfRecordV1,
} from "@karst/nf-core";
import {
  clientDataUrl,
  ecosystemLibraryNamespacesFromNamespace,
  nfRecordIdOf,
  nfUnitIdOf,
  type ClientInterpretedDeliveryPortV1,
  type NfRecordId,
  type NfUnitId,
  type RevisionManifest,
  type SlotId,
  type ObservationReleaseV1,
} from "@karst/atlas";
import { workCount, workTimed } from "@karst/crypto/work";
import {
  installInterpreterInstanceWithLibraries,
  type InterpretedLibraryNamespace,
} from "../shared-client-adapter";
import {
  interpretedGraphOf,
  previewInterpretedCandidate,
  type ClientStore,
  type PreviewAbortReason,
  type PreviewTransport,
} from "../application-client";
import { installedClientImagePort } from "./program-client-image";
import type { InstalledClientEcosystem } from "./boot";
import { interpretedSlotPorts, type InterpretedSlotSuccessor } from "../interpreted-slot-successor";
import type { ClientExecutionContext } from "./install";
import type { AdmittedServerOperationRuntime } from "./admitted-server-operation";
import { beginNativeRouterQueryPreviewBindings } from "./managed-query-read";
import type { NativeServerIdentitiesV1 } from "@karst/atlas";

/** One record this page installed: its decoded units by id, the basis of the next exchange. */
interface HeldRecord {
  readonly recordId: NfRecordId;
  readonly record: NfRecordV1;
  readonly units: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
}

/**
 * Installed records per store, newest last. Bounded: the running record plus the newest pending
 * install are all an exchange can name, so two entries suffice; a third evicts the oldest.
 */
const held = new WeakMap<object, HeldRecord[]>();
const HELD_LIMIT = 2;

function keyOf(store: ClientStore): object {
  return store.identity ?? store;
}

function hold(store: ClientStore, record: HeldRecord): void {
  const key = keyOf(store);
  const existing = held.get(key);
  // Retention ends with the store, not only with its identity's collection.
  if (existing === undefined)
    store.onDispose?.(() => {
      held.delete(key);
    });
  const rows = (existing ?? []).filter((row) => row.recordId !== record.recordId);
  rows.push(record);
  while (rows.length > HELD_LIMIT) rows.shift();
  held.set(key, rows);
}

/** The record the store runs and its retained units; undefined when it runs none. */
function running(store: ClientStore): HeldRecord | undefined {
  const recordId = interpretedGraphOf(store).recordId;
  return recordId === undefined
    ? undefined
    : held.get(keyOf(store))?.find((row) => row.recordId === recordId);
}

/** The record an exchange names as `have`: the running record whose units this page holds. */
export function interpretedRecordOf(store: ClientStore): NfRecordId | null {
  return running(store)?.recordId ?? null;
}

const defaultRead = async (ref: Readonly<{ url: string; hash: string }>): Promise<Uint8Array> => {
  const response = await fetch(ref.url, { headers: { accept: "application/json" } });
  if (!response.ok)
    throw new Error(`interpreted client data ${ref.url} failed with HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

/** Host libraries by `installedLibraryId`: the served library modules this page imported. */
export type InterpretedLibraryResolver = (
  installedLibraryId: string,
) => InterpretedLibraryNamespace | undefined;

/**
 * The installed host libraries by content id: the base library, and each linked root's exact
 * namespace (the link's aggregate `export *` loses defaults and names two roots share).
 */
export function interpretedLibraryResolver(
  libraryId: string | undefined,
  library: InterpretedLibraryNamespace | undefined,
  ecosystem: InstalledClientEcosystem | undefined,
): InterpretedLibraryResolver {
  const namespaces =
    ecosystem === undefined
      ? undefined
      : ecosystemLibraryNamespacesFromNamespace(ecosystem.namespace);
  return (id) => (id === libraryId ? library : namespaces?.get(id));
}

function unsupportedBinding(slot: string): unknown {
  return Object.freeze({
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
    fault: "user",
    diagnostics: [
      {
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-external-binding",
        binding: slot,
      },
    ],
    repair: {
      id: "choose-supported-execution-profile",
      params: { projection: "client", binding: slot },
    },
  });
}

/** Every interpreted slot of `record` with its re-land key: what the cold image's slot roster omits. */
export function interpretedSlotKeysOf(
  successor: InterpretedSlotSuccessor,
): ReadonlyMap<SlotId, string> {
  return new Map([...successor.slots].map(([slot, row]) => [slot, row.key]));
}

/** A record and every unit an opening read and verified, not yet installed. */
export interface ReadInterpretedRecord {
  readonly recordId: NfRecordId;
  readonly record: NfRecordV1;
  readonly units: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
}

/**
 * Opening or reload: read the record and every unit from their content URLs, verify each against
 * its id once and decode it. Undefined when the manifest names no interpreted record.
 */
export async function readInterpretedRecord(
  manifest: RevisionManifest,
  port: ClientInterpretedDeliveryPortV1 | undefined,
): Promise<ReadInterpretedRecord | undefined> {
  const ref = manifest.interpreted?.record;
  if (ref === undefined) return undefined;
  const read = port?.read ?? defaultRead;
  const recordBytes = await read(ref);
  if (nfRecordIdOf(recordBytes) !== ref.hash) {
    throw new NfUnitError(nfUnitDiagnostic("id-mismatch", "record"));
  }
  // The root names its units and its host-binding parts; all are read in one round.
  const refs = nfRecordRootRefsV1(recordBytes, { verify: "stored" });
  workCount("client-executor.interpreted-open.units", refs.units.length);
  workCount("client-executor.interpreted-open.parts", refs.bindingParts.length);
  const [unitRows, partRows] = await Promise.all([
    Promise.all(
      refs.units.map(async (unitId) => {
        const bytes = await read({ url: clientDataUrl(unitId), hash: unitId });
        workCount("client-executor.interpreted-open.bytes", bytes.byteLength);
        if (nfUnitIdOf(bytes) !== unitId)
          throw new NfUnitError(nfUnitDiagnostic("id-mismatch", `unit ${unitId}`));
        return [unitId, decodeNfUnitV1(bytes, { verify: "stored" })] as const;
      }),
    ),
    // Each part is hashed against its id when the record decodes (`verify: "stored"`).
    Promise.all(
      refs.bindingParts.map(
        async ({ partId }) =>
          [partId, await read({ url: clientDataUrl(partId), hash: partId })] as const,
      ),
    ),
  ]);
  const record = decodeNfRecordV1(recordBytes, { verify: "stored" }, new Map(partRows));
  const units = new Map<NfUnitId, DecodedNfUnitV1>(unitRows);
  return Object.freeze({ recordId: ref.hash as NfRecordId, record, units });
}

/** The installed library of every host binding of `record`; refuses one this page did not import. */
export function interpretedLibrariesOf(
  record: NfRecordV1,
  libraries: InterpretedLibraryResolver,
): ReadonlyMap<string, InterpretedLibraryNamespace> {
  const resolved = new Map<string, InterpretedLibraryNamespace>();
  for (const binding of record.hostBindings) {
    const namespace = libraries(binding.installedLibraryId);
    if (namespace === undefined) throw unsupportedBinding(binding.slot);
    resolved.set(binding.installedLibraryId, namespace);
  }
  return resolved;
}

export interface OpenedInterpretedRecord {
  readonly successor: InterpretedSlotSuccessor;
  /** Retain the installed record and units once its slots are defined. */
  readonly retain: () => void;
}

/** Install an opening's record into a new store, synchronously (inside a cold reveal). */
export function installOpenedInterpretedRecord(
  read: ReadInterpretedRecord,
  input: {
    readonly store: ClientStore;
    readonly ref: (slot: SlotId) => (props: unknown) => unknown;
    readonly library: InterpretedLibraryNamespace;
    readonly libraries: ReadonlyMap<string, InterpretedLibraryNamespace>;
    /** The project release the opening runs (page observation's basis); absent: `basis-unknown`. */
    readonly release?: ObservationReleaseV1;
  },
): OpenedInterpretedRecord {
  const installed = installInterpreterInstanceWithLibraries({
    kind: "application",
    recordId: read.recordId,
    record: read.record,
    units: read.units,
    library: input.library,
    libraries: input.libraries,
    store: input.store,
    ref: input.ref,
    correspondence: null,
    ...(input.release === undefined ? {} : { release: input.release }),
  });
  return Object.freeze({
    successor: installed.successor,
    retain: () =>
      hold(input.store, { recordId: read.recordId, record: read.record, units: installed.units }),
  });
}

/** A record delta applies to the record this page runs (`basis`), and a unit delta to one of its units. */
function decodedSuccessor(
  message: Uint8Array | string | object,
  kind: "release" | "preview",
  basis: HeldRecord | undefined,
): DecodedNfSuccessorV1 {
  const decoded = workTimed("client-executor.interpreted-successor-decode", () =>
    decodeNfSuccessorV1(
      message,
      { verify: "issuer" },
      (id) => (id === basis?.recordId ? basis.record : undefined),
      (id) => basis?.units.get(id),
    ),
  );
  if (decoded.projection !== "client" || decoded.binding.kind !== kind) {
    throw new NfUnitError(nfUnitDiagnostic("malformed", "binding"));
  }
  return decoded;
}

/** The carried units by id, plus what the basis this page holds lends. */
function unitsOf(decoded: DecodedNfSuccessorV1): ReadonlyMap<NfUnitId, DecodedNfUnitV1> {
  return new Map(
    decoded.units.map((row) => [row.id, Object.freeze({ unit: row.unit, node: row.node })]),
  );
}

/** A basis the issuer named that this page does not run is no basis for this exchange. */
function checkedBasis(decoded: DecodedNfSuccessorV1, basis: HeldRecord | undefined): void {
  if (decoded.basis !== null && decoded.basis !== basis?.recordId) {
    throw new NfUnitError(nfUnitDiagnostic("malformed", "basis"));
  }
}

export interface ReleaseInterpretedRecord {
  readonly successor: InterpretedSlotSuccessor;
  /** Retain the installed record and units (call once the patch commits). */
  readonly retain: () => void;
}

/**
 * Release: request the successor message for the record the manifest names against the record this
 * page runs, decode it and install. The loader applies the returned successor with the ESM patch
 * and refuses it when the records differ (KST_CLIENT_REVISION_DELIVERY_REFUSED `inapplicable`): the page requests again.
 */
export async function releaseInterpretedRecord(input: {
  readonly want: NfRecordId;
  readonly store: ClientStore;
  readonly ref: (slot: SlotId) => (props: unknown) => unknown;
  readonly library: InterpretedLibraryNamespace;
  readonly libraries: InterpretedLibraryResolver;
  readonly successor: NonNullable<ClientInterpretedDeliveryPortV1["successor"]>;
  /** The release the manifest names (page observation's basis); absent: `basis-unknown`. */
  readonly release?: ObservationReleaseV1;
}): Promise<ReleaseInterpretedRecord> {
  const basis = running(input.store);
  const message = await input.successor({ have: basis?.recordId ?? null, want: input.want });
  workCount("client-executor.interpreted-release.bytes", message.byteLength);
  const decoded = decodedSuccessor(message, "release", basis);
  checkedBasis(decoded, basis);
  const installed = installInterpreterInstanceWithLibraries({
    kind: "application",
    recordId: decoded.record.id,
    record: decoded.record.value,
    units: unitsOf(decoded),
    ...(basis === undefined ? {} : { retained: basis.units }),
    library: input.library,
    libraries: interpretedLibrariesOf(decoded.record.value, input.libraries),
    store: input.store,
    ref: input.ref,
    correspondence: decoded.correspondence,
    ...(input.release === undefined ? {} : { release: input.release }),
  });
  return Object.freeze({
    successor: installed.successor,
    retain: () =>
      hold(input.store, {
        recordId: decoded.record.id,
        record: decoded.record.value,
        units: installed.units,
      }),
  });
}

/**
 * Unsaved preview: install the candidate record from the preview's successor message as
 * a provisional transaction over the running record. The candidate's units
 * are not retained; `revertClientPreview` or the next release discards them. False when
 * the candidate cannot run in place, so it has no preview. `hooks` install what the preview
 * carries as its update begins and restore it when it ends (`previewInterpretedSuccessor`, `boot.ts`);
 * `namespaces` (by installed library id) are those of the candidate's library link, loaded for it.
 */
export function installInterpretedPreview(
  store: ClientStore,
  message: Uint8Array | string | object,
  hooks?: Readonly<{
    onBegin: () => void;
    onEnd: (reason: PreviewAbortReason) => void;
    bindTransport?: (slots: ReadonlySet<SlotId>) => PreviewTransport;
    namespaces?: ReadonlyMap<string, InterpretedLibraryNamespace>;
  }>,
): boolean {
  const basis = running(store);
  const decoded = decodedSuccessor(message, "preview", basis);
  checkedBasis(decoded, basis);
  if (decoded.binding.kind !== "preview")
    throw new NfUnitError(nfUnitDiagnostic("malformed", "binding"));
  const carried = unitsOf(decoded);
  const byPath = new Map<string, DecodedNfUnitV1>();
  for (const { path, unitId } of decoded.record.value.units) {
    const unit = carried.get(unitId) ?? basis?.units.get(unitId);
    if (unit === undefined) throw new NfUnitError(nfUnitDiagnostic("malformed", `units ${unitId}`));
    byPath.set(path, unit);
  }
  // The saved record's libraries, and any other the installed image links, resolved as a
  // release resolves them. A library the image does not link stays missing: the preview refuses.
  const libraries = new Map(interpretedGraphOf(store).libraries);
  const image = installedClientImagePort.current();
  const installation = image?.installation as { readonly _$clientStore?: ClientStore } | undefined;
  if (installation?._$clientStore === store && image !== undefined) {
    const installed = interpretedLibraryResolver(image.libraryId, image.library, image.ecosystem);
    for (const { installedLibraryId } of decoded.record.value.hostBindings) {
      const namespace = libraries.has(installedLibraryId)
        ? undefined
        : installed(installedLibraryId);
      if (namespace !== undefined) libraries.set(installedLibraryId, namespace);
    }
  }
  // Then the namespaces of the candidate's own link, loaded for it, that the saved ones lack.
  for (const [installedLibraryId, namespace] of hooks?.namespaces ?? [])
    if (!libraries.has(installedLibraryId)) libraries.set(installedLibraryId, namespace);
  return previewInterpretedCandidate({
    store,
    libraries,
    epoch: decoded.binding.epoch,
    recordId: decoded.record.id,
    record: decoded.record.value,
    units: byPath,
    correspondence: decoded.correspondence,
    ...(hooks === undefined ? {} : { onBegin: hooks.onBegin, onEnd: hooks.onEnd }),
    ...(hooks?.bindTransport === undefined ? {} : { bindTransport: hooks.bindTransport }),
  });
}

/**
 * A preview's transport over `client`'s runtime binders, as a release's patch loader composes
 * them (`landInterpreted`): operation stubs through `bind`, Managed Router actions through one
 * binding transaction, native queries through one preview correlation transaction
 * (`beginNativeRouterQueryPreviewBindings`) over `slots`; linked reference ids translate through
 * `identities`, the table current when the preview opens. `abort` releases the action bindings
 * and query correlations it committed and restores the ones they replaced.
 */
export function previewTransportBinder(
  client: ClientExecutionContext,
  runtime: Pick<
    AdmittedServerOperationRuntime,
    "bind" | "bindQuery" | "beginManagedActionBindings"
  >,
  identities: NativeServerIdentitiesV1 | undefined,
  slots: ReadonlySet<SlotId>,
): PreviewTransport {
  const actions = runtime.beginManagedActionBindings();
  let queries: ReturnType<typeof beginNativeRouterQueryPreviewBindings>;
  try {
    queries = beginNativeRouterQueryPreviewBindings(client, runtime.bindQuery, slots);
  } catch (error) {
    actions.abort();
    throw error;
  }
  let ended = false;
  return Object.freeze({
    portsFor: (slot: SlotId) =>
      interpretedSlotPorts(
        {
          bindServerOperation: runtime.bind,
          bindManagedRouterAction: actions.bind,
          bindNativeRouterQuery: queries.binderFor(slot),
        },
        identities,
      ),
    commit() {
      actions.commit();
      queries.commit();
    },
    abort() {
      if (ended) return;
      ended = true;
      try {
        queries.abort();
      } finally {
        actions.abort();
      }
    },
  });
}

/** A coded interpreted-delivery refusal as a boot diagnostic; undefined for an uncoded failure. */
export function interpretedDeliveryDiagnostic(error: unknown):
  | {
      readonly code: string;
      readonly fault: "user" | "system";
      readonly message: string;
      readonly params: Record<string, string>;
      readonly repairId: string;
    }
  | undefined {
  if (error instanceof NfUnitError) {
    return Object.freeze({
      code: error.diagnostic.code,
      fault: error.diagnostic.fault,
      message: error.message,
      params: Object.freeze({ reason: error.diagnostic.reason, field: error.diagnostic.field }),
      repairId: error.diagnostic.repair.id,
    });
  }
  if (
    typeof error !== "object" ||
    error === null ||
    typeof (error as { code?: unknown }).code !== "string"
  )
    return undefined;
  const coded = error as {
    code: string;
    fault?: unknown;
    message?: unknown;
    repair?: { id?: unknown; params?: unknown };
    repairId?: unknown;
  };
  const params: Record<string, string> = {};
  const source = coded.repair?.params;
  if (typeof source === "object" && source !== null) {
    for (const [key, value] of Object.entries(source))
      if (typeof value === "string") params[key] = value;
  }
  return Object.freeze({
    code: coded.code,
    fault: coded.fault === "user" ? ("user" as const) : ("system" as const),
    message:
      typeof coded.message === "string"
        ? coded.message
        : `${coded.code}: interpreted client record refused`,
    params: Object.freeze(params),
    repairId:
      typeof coded.repair?.id === "string"
        ? coded.repair.id
        : typeof coded.repairId === "string"
          ? coded.repairId
          : "report-system-fault",
  });
}
