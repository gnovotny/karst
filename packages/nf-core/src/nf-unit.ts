/**
 * NF execution units and NF records.
 *
 * A unit is one interpreted module of one projection. An NF record is the small, projection-wide
 * table that names the units. Both are canonical JSON (`@karst/crypto` `canonicalJsonBytes`):
 * the same bytes are the id preimage (`nfUnitIdOf`, `nfRecordIdOf`), the stored
 * file, the HTTP body and the successor-message payload. The embedded module NF is the existing
 * `WireModule` JSON, so one `JSON.parse` of a unit yields it and `decode` accepts the parsed object.
 * In memory a unit travels with its decoded module node instead: the encoder writes `encode(node)`
 * and the decoder returns the node, so no holder keeps the wire module.
 *
 * Neither carries an external artifact digest: the pairing of interpreted code and ESM image lives
 * in the exchange binding (see `nf-successor.ts`), so an ESM edit does not rewrite units.
 *
 * Encoding writes rows with an unambiguous key in canonical order, so equal inputs give equal ids
 * whatever order the producer built them in. Decoding refuses rows out of that order. Rows without
 * a unique key (`bindings`, `sites`, `initDependencies`, server `queries`) keep the producer's order.
 *
 * Decoding accepts bytes, JSON text or an already-parsed value. `verify: "stored"` is for bytes read
 * from storage: it additionally re-encodes canonically and refuses bytes that differ (a stored file
 * must be exactly the id preimage). `verify: "issuer"` is for values the Karst issuer produced and
 * delivered from memory and skips that re-encode. Both check structure, exact key
 * populations, every field's type, row order, the embedded module and `moduleId`. Refusals are
 * KST_EXECUTION_UNIT_UNDECODABLE with reason `malformed`, `noncanonical`, `unsupported-abi` or `id-mismatch`.
 *
 * Browser-safe: no Node imports.
 */
import {
  canonicalBytewiseCompare,
  canonicalJsonBytes,
  canonicalJsonEqual,
  canonicalJsonText,
  hashCanonicalId,
  isCanonicalId,
} from "@karst/crypto";
import { reuseAssertEnabled } from "@karst/crypto/work";
import {
  adoptTrustedAuthoredSiteRosterRow,
  bindContentIdToBytes,
  isReleaseImageId,
  validateAuthoredSiteRosterRow,
  type AuthoredDeclarationNormKind,
  type AuthoredDeclarationRef,
  type AuthoredElementHead,
  type AuthoredNfPathStep,
  type AuthoredNormKind,
  type AuthoredSiteContainer,
  type AuthoredSiteRef,
  type AuthoredSiteRosterRow,
  type AuthoredStatementNormKind,
  type NfUnitId,
  type ReleaseImageId,
} from "@karst/atlas";

import { decode, encode, NfWireVersionError, type WireModule } from "./codec";
import { moduleStatements } from "./decl-index";
import { authoredElementAttributesV1 } from "./element-attributes";
import { schemaChildRole } from "./generated/shape.gen";
import { childAt, childCount } from "./schema/walk";
import type { JsonValue } from "./json-value";
import type { NfCrossHostCallV1, NfExternalAbi, NfLinkingAbi } from "./nf";
import { IrError, type NormNode } from "./node";
import type { SharedCallGrant, SharedHostBinding } from "./shared-execution";
import {
  parseHostExecutorsV1,
  type InterpreterExecutionDefaults,
  type InterpreterProfile,
} from "./execution-selection";
import type {
  NfExecutionProfile,
  RelaxedNfExecutionProfile,
  ResourcePosture,
  MeteredResourcePosture,
} from "./nf";
import { RELAXED_PROFILE_ID } from "./nf";

export const NF_UNIT_ABI = "nf-unit/7" as const;
export const NF_RECORD_ABI = "nf-record/6" as const;
/** Domain of one module's host-binding part of an NF record. */
export const NF_RECORD_BINDINGS_DOMAIN = "nf-record-bindings/1" as const;
const LINKER_ABI = "nf-linker/2" as const;
const APPLICATION_ABI = "nf-application/2" as const;
const DECLARATION_GRAIN_ABI = "nf-declaration-grain/2" as const;
const CALL_ABI = "linked-call/1" as const;
const LIVE_VALUE_ABI = "live-value/1" as const;

// ── Diagnostics (KST_EXECUTION_UNIT_UNDECODABLE) ───────────────────────────────────────────────────

export type NfUnitReason = "malformed" | "noncanonical" | "unsupported-abi" | "id-mismatch";

export interface NfUnitDiagnostic {
  readonly code: "KST_EXECUTION_UNIT_UNDECODABLE";
  readonly fault: "system";
  readonly reason: NfUnitReason;
  /** Path of the first offending field, for example `bindings[2].slot`. */
  readonly field: string;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: { readonly reason: NfUnitReason; readonly field: string };
  };
}

export function nfUnitDiagnostic(reason: NfUnitReason, field: string): NfUnitDiagnostic {
  return Object.freeze({
    code: "KST_EXECUTION_UNIT_UNDECODABLE" as const,
    fault: "system" as const,
    reason,
    field,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({ reason, field }),
    }),
  });
}

/** Raised for an undecodable unit, NF record or successor message. */
export class NfUnitError extends Error {
  constructor(readonly diagnostic: NfUnitDiagnostic) {
    super(
      `KST_EXECUTION_UNIT_UNDECODABLE: NF unit data ${diagnostic.reason} at ${diagnostic.field}`,
    );
    this.name = "NfUnitError";
  }
}

/** @internal Shared with `nf-successor.ts`. */
export function refuse(reason: NfUnitReason, field: string): never {
  throw new NfUnitError(nfUnitDiagnostic(reason, field));
}

// ── Types ───────────────────────────────────────────────────────────────────

export interface NfUnitBindingRefV1 {
  readonly modulePath: string;
  readonly localName: string;
}

export interface NfUnitImportRowV1 {
  readonly local: string;
  readonly imported: string;
  readonly specifier: string;
}

export interface NfUnitExportRowV1 {
  readonly exportName: string;
  readonly localName: string;
}

/** A literal project `import()` of the module and the partition module it resolves to. */
export interface NfUnitDynamicImportRowV1 {
  readonly specifier: string;
  readonly modulePath: string;
}

export interface NfUnitOwnedRowV1 {
  readonly localName: string;
  readonly nodeId: string;
  readonly cellKind: "definition" | "state";
  readonly hoisted: boolean;
}

export type NfUnitBindingV1 =
  | { readonly kind: "internal-cell"; readonly local: string; readonly to: NfUnitBindingRefV1 }
  /** The target is the record's `externalTargets` row named by `slot`. */
  | { readonly kind: "external-export"; readonly local: string; readonly slot: string }
  | {
      readonly kind: "environment";
      readonly local: string;
      readonly slot: string;
      readonly bindingClass: "capability" | "library";
    };

export interface NfUnitEnvironmentRowV1 {
  readonly localSlot: string;
  readonly localName: string;
  readonly specifier: string;
  readonly importedName: string;
  readonly bindingClass: "capability" | "library";
}

/**
 * Client-to-server link of this module (`CrossHostLinkRequirement` without `importingModulePath`).
 * `call` says how the client reaches the server entry: programs resolve it by `entryId`;
 * an application operation or query link names its stub row in this unit's `operations` or `queries`.
 */
export interface NfCrossHostRowV1 {
  readonly localSlot: string;
  readonly localName: string;
  readonly serverPartitionId: string;
  readonly serverModulePath: string;
  readonly serverLocalName: string;
  readonly entryId: string;
  readonly call: NfCrossHostCallV1;
}

/**
 * `AdmittedServerOperationStub` (`client-executor` `compile/contracts.ts`, ~line 941) without
 * `emittedName`: there is no emitted code any more.
 */
export interface NfOperationStubRowV1 {
  readonly serverReferenceId: string;
  /**
   * The authored name the module-scope record exposes this operation under (an application module's
   * server export read by native code), when it has one. The installer defines the record's
   * transport getter for it from the unit alone.
   */
  readonly recordName?: string;
  readonly binding:
    | { readonly serverReferenceId: string }
    | {
        readonly actionProjectionId: string;
        readonly declarationSiteId: string;
        readonly serverReferenceId: string;
      };
}

/**
 * `NativeRouterQueryStub` (`client-executor` `compile/contracts.ts`, ~line 689) without the emitted
 * names and `ownerSlot` (the unit's own module-scope slot), plus the query declaration row the
 * compiler's transport rows carry beside it (`application-interpreter.ts`, `transportRowsOf`).
 * `contract.arguments` / `contract.result` are the server-operation transport contracts; they live
 * in a package this one cannot import, so they are carried as JSON and validated by their owner.
 */
export interface NfQueryStubRowV1 {
  readonly querySiteId: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly sourceServerReferenceId: string;
  readonly routerKey: string;
  readonly contract: { readonly arguments: JsonValue; readonly result: JsonValue };
  readonly declarationNodeId: string;
  readonly callNodeId: string;
  /**
   * `<path>#<local>` of the installed `query` import, or of the `@solidjs/router` namespace import
   * whose member it calls (its host-binding slot).
   */
  readonly constructorSlot: string;
  /** Local name of the query's source argument when it is a plain identifier. */
  readonly sourceLocal?: string;
  /**
   * `<path>#<local>` of the `karst/reactive-data` `withLiveRefresh` import wrapping the query
   * (its host-binding slot), when the declaration has one; the host correlates the wrapped query.
   */
  readonly liveRefreshSlot?: string;
}

/**
 * A client module-level Router action declaration whose constructor call takes the managed binding
 * as its source argument, as the compiled module's action stub replaces that argument.
 */
export interface NfActionStubRowV1 {
  readonly declarationNodeId: string;
  readonly callNodeId: string;
  /**
   * `<path>#<local>` of the installed `action` import, or of the `@solidjs/router` namespace import
   * whose member it calls (its host-binding slot).
   */
  readonly constructorSlot: string;
  readonly binding: {
    readonly actionProjectionId: string;
    readonly declarationSiteId: string;
    readonly serverReferenceId: string;
  };
}

/**
 * One managed Router query read of a component this module declares: the row the interpreted
 * client binds the read through (`managedQueryReadBinderFor`), as a compiled module binds its
 * `ManagedQueryReadPlan` with delivery attached. Rows exist for component reads only (census
 * `kind: "component"`); route-preload reads stay native Router calls and have none. A query read
 * with no row runs as a plain Router read and registers unclassified, so an action answers it
 * directly.
 */
export interface NfQueryReadRowV1 {
  /**
   * The census use-site id (`NativeQueryUseSite.queryUseSiteId`): the id the server's active-view
   * roster names the read by, and the managed read's `occurrence`. The row's key.
   */
  readonly queryUseSiteId: string;
  /**
   * The census `sourceUse.occurrencePath` of the read in this unit's module NF: `root.<i>.<j>...`,
   * child indexes from the module root. `root.<i>` is a module-level `ComponentDecl`, the read's
   * owner. The node there is the read: a `Call` (call role), the last `ChainCall` segment of an
   * optional call `q?.(x)`, or an `Ident` argument of a `Call` or `ChainCall` (value role,
   * `createMemo(q)`). The runtime binds the read by its position below the component
   * declaration, so two identical reads in one component bind apart.
   */
  readonly occurrencePath: string;
  /** The query's source key (`queryId`); its version and source reference are per-release data. */
  readonly queryId: string;
  /** The query's transport contracts (`NativeQueryUseSite.contract`), carried as JSON. */
  readonly contract: { readonly arguments: JsonValue; readonly result: JsonValue };
  /**
   * The read's settlement and the leaf routes whose active view holds it, as
   * `deriveNativeActiveKeyDelivery` projects them from the admitted artifact (`settlement` is
   * `active-key` or `ordinary-revalidation`; route-preload reads have no row).
   */
  readonly delivery: {
    readonly settlement: "active-key" | "ordinary-revalidation";
    readonly activeLeafRouteIds: readonly string[];
  };
}

/** Server entry this module owns, with the identities clients call it by. */
export interface NfServerEntryRowV1 {
  readonly entryId: string;
  readonly exportName: string;
  readonly serverReferenceId?: string;
  readonly operationVersion?: string;
}

/**
 * Effects `Signature` (`@karst/nf-effects` `model.ts`, ~line 131). `effects` rows are the effect
 * model's `EffectEdge`s, owned by a package this one cannot import, so they are carried as JSON.
 */
export interface NfRouteEnvelopeV1 {
  readonly name: string;
  readonly effects: readonly JsonValue[];
}

/**
 * One interpreted server route: `RouteEntry` (`server-host` `artifact.ts`, ~line 147) with a
 * `nf` handler, in the field set `currentRouteOf` (project service `publish.ts`, ~line 1668) copies
 * from the published route. `path` is `RouteEntry.path`, the route id. `capture`, `seed`, `argsSchema`
 * and the auth/seed handler kinds do not occur on interpreted routes. Optional fields are absent,
 * never `undefined`.
 */
export interface NfServerRouteRowV1 {
  readonly path: string;
  readonly handler: { readonly partitionId: string; readonly entryId: string; readonly id: string };
  readonly envelope: NfRouteEnvelopeV1;
  readonly params: readonly string[];
  readonly projectionVersion: number;
  /** `CapabilityImport` (`@karst/nf-effects`). */
  readonly capabilityImports?: readonly {
    readonly local: string;
    readonly path: readonly string[];
    readonly namespaceExport?: string;
  }[];
  /** `TableImport` (`@karst/db`). */
  readonly tableImports?: readonly {
    readonly local: string;
    readonly entity: string;
    readonly exported?: string;
  }[];
  /** `DrizzleOperatorImport` (`@karst/db`); `operator` is a `DrizzlePureImport` name. */
  readonly drizzleOperatorImports?: readonly {
    readonly local: string;
    readonly operator: string;
  }[];
}

/**
 * One native query whose source is an entry of this server unit: `NativeRouterQueryRecord`
 * (`atlas` `native-solid-data-operations.ts`) plus the `source` projection
 * `deriveServerExecutionManifest` copies (`server-host` `selected-artifact-admission.ts`).
 * `modulePath` is the declaring module, interpreted or ESM; `source.modulePath` is this unit.
 */
export interface NfServerQueryRowV1 {
  readonly modulePath: string;
  readonly exportName: string;
  readonly routerKey: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly declarationId: string;
  readonly sourceServerReferenceId: string;
  readonly source: {
    readonly callableId: string;
    readonly declarationId: string;
    readonly modulePath: string;
    readonly exportName: string;
  };
}

/** Server unit: identities and serving rows of the entries this module owns. */
export interface NfServerRowsV1 {
  readonly entries: readonly NfServerEntryRowV1[];
  readonly routes: readonly NfServerRouteRowV1[];
  readonly queries: readonly NfServerQueryRowV1[];
}

/** One export as importers observe it. */
export interface NfSummaryExportV1 {
  readonly name: string;
  /** `component` for a `ComponentDecl`, `callable` for a declared function, `value` otherwise. */
  readonly bindingKind: "component" | "callable" | "value";
  /** `live-value/1` exactly for a `value`, `linked-call/1` otherwise. */
  readonly callAbi: NfExternalAbi;
  /**
   * An async `"use server"` function declaration (`FuncDecl[server]`, async flavor). A server value
   * that reaches one is refused (`validateReachableServerValues`), so importers' checks read it.
   * Present only when true.
   */
  readonly asyncServerRoot?: true;
}

/** Effective signature of one exported definition (server projection). */
export interface NfSummaryEffectV1 {
  readonly name: string;
  /** Canonical JSON of the effect model's `unionSignatures` result; opaque here (no `@karst/nf-effects` dependency). */
  readonly signature: JsonValue;
}

/**
 * What importers observe of a module: the cutoff compares it to
 * decide whether importers are prepared again. Every field follows from the unit's own rows and
 * module, and decoding checks that it agrees with them.
 */
export interface NfInterfaceSummaryV1 {
  /** By `name`; exactly the unit's export names. */
  readonly exports: readonly NfSummaryExportV1[];
  /** By `localName`; exactly the unit's owned rows without node ids. */
  readonly owned: readonly {
    readonly localName: string;
    readonly cellKind: "definition" | "state";
  }[];
  /** The unit's resolved module profile: strict-to-relaxed grant validity of importers reads it. */
  readonly profile: InterpreterProfile;
  /** By `name`, each an export name. Always `[]` on the client projection. */
  readonly effects: readonly NfSummaryEffectV1[];
}

export interface NfUnitV1 {
  readonly abi: typeof NF_UNIT_ABI;
  readonly projection: "client" | "server";
  /** Selects declaration-grain body and bindings (program) or whole-module (application). */
  readonly linkingAbi: NfLinkingAbi;
  readonly path: string;
  /**
   * The id of the unit's module NF (program: the inline-server view file), which travels beside the
   * unit value as its node and in the bytes as the `module` wire member; checked at both.
   */
  readonly moduleId: string;
  /** Carried import rows, by `local`. */
  readonly imports: readonly NfUnitImportRowV1[];
  /** Resolved module profile. */
  readonly profile: InterpreterProfile;
  /** Indices into `moduleStatements(module)` that the partition keeps, strictly increasing. */
  readonly body: readonly number[];
  /** By `exportName`. */
  readonly exports: readonly NfUnitExportRowV1[];
  /** By `localName`. */
  readonly owned: readonly NfUnitOwnedRowV1[];
  /** Resolved bindings in linker order (not re-sorted here). */
  readonly bindings: readonly NfUnitBindingV1[];
  /** Bound environment rows, by `localSlot`. */
  readonly environment: readonly NfUnitEnvironmentRowV1[];
  /** Module paths this module's initialization depends on, in statement order. */
  readonly initDependencies: readonly string[];
  /** Each literal project `import()` specifier of the body and its partition module, by `specifier`. */
  readonly dynamicImports: readonly NfUnitDynamicImportRowV1[];
  /** Client projection only (`[]` on server), by `localSlot`. */
  readonly crossHost: readonly NfCrossHostRowV1[];
  /** Client projection only, by `serverReferenceId`. */
  readonly operations: readonly NfOperationStubRowV1[];
  /** Client projection only, by `queryId`. */
  readonly queries: readonly NfQueryStubRowV1[];
  /** Client projection only, by `declarationNodeId`. */
  readonly actions: readonly NfActionStubRowV1[];
  /** Client projection only, by `queryUseSiteId`: the managed query reads of its components. */
  readonly reads: readonly NfQueryReadRowV1[];
  /** Server projection only. */
  readonly server: NfServerRowsV1 | null;
  /** Roster-free authored-site rows of this module; wire site rows in the bytes (see "Site rows"). */
  readonly sites: readonly AuthoredSiteRosterRow[];
  readonly summary: NfInterfaceSummaryV1;
}

export interface NfRecordUnitRefV1 {
  readonly path: string;
  readonly unitId: NfUnitId;
}

/** A stored record's reference to one module's host-binding part, by its `b3:` content id. */
export interface NfRecordBindingPartRefV1 {
  readonly path: string;
  readonly partId: `b3:${string}`;
}

/**
 * One module's host-binding part: the canonical JSON bytes of
 * `{ domain: "nf-record-bindings/1", modulePath, rows }` and their `b3:` content id.
 */
export interface NfRecordPartV1 {
  readonly id: `b3:${string}`;
  readonly bytes: Uint8Array;
}

/** A stored record: its root bytes (the `NfRecordId` preimage) and every part the root names. */
export interface EncodedNfRecordV1 {
  readonly bytes: Uint8Array;
  /** By part id, in root order. */
  readonly parts: ReadonlyMap<`b3:${string}`, Uint8Array>;
}

/**
 * Where a decoder reads a record's parts by content id: bytes, JSON text or a parsed value. A
 * function may throw its own missing-closure error; an absent part otherwise refuses
 * {@link NfRecordPartMissingError}.
 */
export type NfRecordPartReaderV1 =
  | ReadonlyMap<string, Uint8Array | string | object>
  | ((partId: `b3:${string}`) => Uint8Array | string | object | undefined);

/** A record's host-binding part its reader did not hold. */
export class NfRecordPartMissingError extends Error {
  constructor(readonly partId: `b3:${string}`) {
    super(`NF record host-binding part ${partId} is absent`);
    this.name = "NfRecordPartMissingError";
  }
}

export interface NfRecordEntryV1 {
  readonly entryId: string;
  readonly modulePath: string;
  readonly exportName: string;
  readonly callAbi: typeof CALL_ABI;
}

export interface NfExternalTargetRowV1 {
  readonly slot: string;
  readonly target:
    | { readonly kind: "same-image"; readonly partitionId: string }
    | {
        readonly kind: "external-image";
        readonly partitionId: string;
        readonly releaseImageId: ReleaseImageId;
      };
  readonly targetModulePath: string;
  readonly exportName: string;
  /** Application client resolver: `_$ref(slot)` for a component, a module-scope read for a value. */
  readonly bindingKind: "component" | "value";
  readonly callAbi: NfExternalAbi;
}

/** `SharedNfExecutionProfile` without its per-module, host-binding and grant tables. */
export interface NfRecordProfileV1 {
  readonly id: "unified-interpreter/v1";
  readonly projection: "client" | "server";
  readonly sourceOwner: "project" | "program";
  readonly defaults: InterpreterExecutionDefaults;
  readonly programProfile: InterpreterProfile | null;
  readonly relaxed: RelaxedNfExecutionProfile;
  readonly strict: NfExecutionProfile;
}

export interface NfRecordV1 {
  readonly abi: typeof NF_RECORD_ABI;
  readonly projection: "client" | "server";
  readonly partitionId: string;
  readonly linkingAbi: NfLinkingAbi;
  readonly linkerAbi: typeof LINKER_ABI;
  readonly profile: NfRecordProfileV1;
  /** By `path`. */
  readonly units: readonly NfRecordUnitRefV1[];
  /** By `entryId`; every `modulePath` is a unit path. */
  readonly entries: readonly NfRecordEntryV1[];
  /** By `slot`. */
  readonly externalTargets: readonly NfExternalTargetRowV1[];
  /** By (`fromPartitionId`, `toPartitionId`). */
  readonly partitionDependencyEdges: readonly {
    readonly fromPartitionId: string;
    readonly toPartitionId: string;
  }[];
  /** By (`slot`, `profile`); `installedLibraryId` is symbolic. */
  readonly hostBindings: readonly SharedHostBinding[];
  /** By `from`. */
  readonly callGrants: readonly SharedCallGrant[];
  /** Module evaluation order: unit paths, each once. */
  readonly initialization: readonly string[];
  readonly siteRosterId: `b3:${string}` | null;
  /**
   * Server only, present only when set: the project's default commit mode (`data.database.commit`),
   * which a server function without its own directive runs in.
   */
  readonly commit?: "autocommit";
  /**
   * Client only, present only when set: the project compiles dormant attachment hooks
   * (`execution.attachmentHooks`), so the application instance registers attachment hosts and
   * elements. Absent, the record and its id are those of a project without the setting.
   */
  readonly attachmentHooks?: true;
}

export interface NfDecodeOptionsV1 {
  /** `"stored"`: bytes read from storage, re-encoded and compared. `"issuer"`: trusted issuer value. */
  readonly verify: "stored" | "issuer";
}

/** A decoded unit with its module NF, decoded once from the embedded `WireModule`. */
export interface DecodedNfUnitV1 {
  readonly unit: NfUnitV1;
  readonly node: NormNode;
}

// ── Validation toolkit (internal; shared with nf-successor.ts) ───────

type Obj = Record<string, unknown>;

/** @internal */
export function rec(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  field: string,
): Obj {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    refuse("malformed", field);
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) refuse("malformed", field);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !(required.includes(key) || optional.includes(key)))
      refuse("malformed", `${field}.${String(key)}`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) refuse("malformed", `${field}.${key}`);
  }
  return value as Obj;
}

/** Refuse `unsupported-abi` when the value names another ABI, before its key population is judged. */
function abiOf(value: unknown, accepted: readonly string[], field: string): void {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const abi = (value as Obj).abi;
    if (typeof abi === "string" && !accepted.includes(abi))
      refuse("unsupported-abi", `${field}.abi`);
  }
}

/** @internal */
export function str(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) refuse("malformed", field);
  return value;
}

/** @internal */
export function uint(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    Object.is(value, -0)
  ) {
    refuse("malformed", field);
  }
  return value;
}

/** @internal */
export function b3(value: unknown, field: string): `b3:${string}` {
  if (!isCanonicalId("b3:", value)) refuse("malformed", field);
  return value as `b3:${string}`;
}

/** @internal */
export function oneOf<const T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value))
    refuse("malformed", field);
  return value as T;
}

function bool(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") refuse("malformed", field);
  return value;
}

function literal<const T extends string>(value: unknown, expected: T, field: string): T {
  if (value !== expected) refuse("malformed", field);
  return expected;
}

/** @internal */
export function arr<T>(value: unknown, field: string, own: (item: unknown, at: string) => T): T[] {
  if (!Array.isArray(value)) refuse("malformed", field);
  return value.map((item: unknown, index) => own(item, `${field}[${index}]`));
}

/** @internal Project-relative path, as `shared-execution-codec.ts` `canonicalPath`. */
export function path(value: unknown, field: string): string {
  const text = str(value, field);
  if (
    text.startsWith("/") ||
    text.endsWith("/") ||
    text.includes("\\") ||
    text.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    refuse("malformed", field);
  }
  return text;
}

/** @internal Plain JSON data (no `undefined`, non-finite numbers, class instances or cycles). */
export function json(value: unknown, field: string, depth = 0): JsonValue {
  if (depth > 64) refuse("malformed", field);
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) refuse("malformed", field);
    return value;
  }
  if (typeof value !== "object") refuse("malformed", field);
  if (Array.isArray(value)) {
    value.forEach((item: unknown, index) => json(item, `${field}[${index}]`, depth + 1));
    return value as JsonValue;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) refuse("malformed", field);
  for (const key of Object.keys(value)) json((value as Obj)[key], `${field}.${key}`, depth + 1);
  return value as JsonValue;
}

type Key = readonly string[];

function compareKeys(left: Key, right: Key): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const compared = canonicalBytewiseCompare(left[index]!, right[index]!);
    if (compared !== 0) return compared;
  }
  return left.length - right.length;
}

/** @internal Rows must be strictly increasing by key: sorted and without duplicates. */
export function ordered<T>(
  rows: readonly T[],
  keyOf: (row: T) => Key,
  field: string,
): readonly T[] {
  for (let index = 1; index < rows.length; index++) {
    if (compareKeys(keyOf(rows[index - 1]!), keyOf(rows[index]!)) >= 0)
      refuse("noncanonical", field);
  }
  return Object.freeze(rows);
}

/** @internal Encode side: a copy of keyed rows in canonical order; other values pass through for validation to judge. */
export function sortedBy<T>(rows: readonly T[], keyOf: (row: T) => Key): readonly T[] {
  return Array.isArray(rows)
    ? [...rows].sort((left, right) => compareKeys(keyOf(left), keyOf(right)))
    : rows;
}

// ── Unit rows ───────────────────────────────────────────────────────────────

const CELL_KINDS = ["definition", "state"] as const;
const BINDING_CLASSES = ["capability", "library"] as const;
const EXTERNAL_ABIS = [CALL_ABI, LIVE_VALUE_ABI] as const;
const PROFILES = ["relaxed", "strict"] as const;
const LINKING_ABIS = [APPLICATION_ABI, DECLARATION_GRAIN_ABI] as const;
const PROJECTIONS = ["client", "server"] as const;

function ownBindingRef(value: unknown, field: string): NfUnitBindingRefV1 {
  const row = rec(value, ["modulePath", "localName"], [], field);
  return Object.freeze({
    modulePath: path(row.modulePath, `${field}.modulePath`),
    localName: str(row.localName, `${field}.localName`),
  });
}

function ownImport(value: unknown, field: string): NfUnitImportRowV1 {
  const row = rec(value, ["local", "imported", "specifier"], [], field);
  return Object.freeze({
    local: str(row.local, `${field}.local`),
    imported: str(row.imported, `${field}.imported`),
    specifier: str(row.specifier, `${field}.specifier`),
  });
}

function ownBinding(value: unknown, field: string): NfUnitBindingV1 {
  const kind = typeof value === "object" && value !== null ? (value as Obj).kind : undefined;
  if (kind === "internal-cell") {
    const row = rec(value, ["kind", "local", "to"], [], field);
    return Object.freeze({
      kind,
      local: str(row.local, `${field}.local`),
      to: ownBindingRef(row.to, `${field}.to`),
    });
  }
  if (kind === "external-export") {
    const row = rec(value, ["kind", "local", "slot"], [], field);
    return Object.freeze({
      kind,
      local: str(row.local, `${field}.local`),
      slot: str(row.slot, `${field}.slot`),
    });
  }
  if (kind === "environment") {
    const row = rec(value, ["kind", "local", "slot", "bindingClass"], [], field);
    return Object.freeze({
      kind,
      local: str(row.local, `${field}.local`),
      slot: str(row.slot, `${field}.slot`),
      bindingClass: oneOf(row.bindingClass, BINDING_CLASSES, `${field}.bindingClass`),
    });
  }
  return refuse("malformed", `${field}.kind`);
}

function ownCrossHost(value: unknown, field: string): NfCrossHostRowV1 {
  const row = rec(
    value,
    [
      "localSlot",
      "localName",
      "serverPartitionId",
      "serverModulePath",
      "serverLocalName",
      "entryId",
      "call",
    ],
    [],
    field,
  );
  const kind =
    typeof row.call === "object" && row.call !== null ? (row.call as Obj).kind : undefined;
  let call: NfCrossHostRowV1["call"];
  if (kind === "program") {
    rec(row.call, ["kind"], [], `${field}.call`);
    call = Object.freeze({ kind });
  } else if (kind === "operation") {
    const callRow = rec(row.call, ["kind", "serverReferenceId"], [], `${field}.call`);
    call = Object.freeze({
      kind,
      serverReferenceId: str(callRow.serverReferenceId, `${field}.call.serverReferenceId`),
    });
  } else if (kind === "query") {
    const callRow = rec(row.call, ["kind", "queryId"], [], `${field}.call`);
    call = Object.freeze({ kind, queryId: str(callRow.queryId, `${field}.call.queryId`) });
  } else {
    return refuse("malformed", `${field}.call.kind`);
  }
  return Object.freeze({
    localSlot: str(row.localSlot, `${field}.localSlot`),
    localName: str(row.localName, `${field}.localName`),
    serverPartitionId: str(row.serverPartitionId, `${field}.serverPartitionId`),
    serverModulePath: path(row.serverModulePath, `${field}.serverModulePath`),
    serverLocalName: str(row.serverLocalName, `${field}.serverLocalName`),
    entryId: str(row.entryId, `${field}.entryId`),
    call,
  });
}

function ownOperation(value: unknown, field: string): NfOperationStubRowV1 {
  const row = rec(value, ["serverReferenceId", "binding"], ["recordName"], field);
  const serverReferenceId = str(row.serverReferenceId, `${field}.serverReferenceId`);
  const recordName = Object.hasOwn(row, "recordName")
    ? str(row.recordName, `${field}.recordName`)
    : undefined;
  const bound =
    typeof row.binding === "object" &&
    row.binding !== null &&
    Object.hasOwn(row.binding, "actionProjectionId");
  const binding = bound
    ? (() => {
        const b = rec(
          row.binding,
          ["actionProjectionId", "declarationSiteId", "serverReferenceId"],
          [],
          `${field}.binding`,
        );
        return Object.freeze({
          actionProjectionId: str(b.actionProjectionId, `${field}.binding.actionProjectionId`),
          declarationSiteId: str(b.declarationSiteId, `${field}.binding.declarationSiteId`),
          serverReferenceId: str(b.serverReferenceId, `${field}.binding.serverReferenceId`),
        });
      })()
    : (() => {
        const b = rec(row.binding, ["serverReferenceId"], [], `${field}.binding`);
        return Object.freeze({
          serverReferenceId: str(b.serverReferenceId, `${field}.binding.serverReferenceId`),
        });
      })();
  if (binding.serverReferenceId !== serverReferenceId)
    refuse("malformed", `${field}.binding.serverReferenceId`);
  return Object.freeze({
    serverReferenceId,
    ...(recordName === undefined ? {} : { recordName }),
    binding,
  });
}

function ownAction(value: unknown, field: string): NfActionStubRowV1 {
  const row = rec(
    value,
    ["declarationNodeId", "callNodeId", "constructorSlot", "binding"],
    [],
    field,
  );
  const b = rec(
    row.binding,
    ["actionProjectionId", "declarationSiteId", "serverReferenceId"],
    [],
    `${field}.binding`,
  );
  return Object.freeze({
    declarationNodeId: b3(row.declarationNodeId, `${field}.declarationNodeId`),
    callNodeId: b3(row.callNodeId, `${field}.callNodeId`),
    constructorSlot: str(row.constructorSlot, `${field}.constructorSlot`),
    binding: Object.freeze({
      actionProjectionId: str(b.actionProjectionId, `${field}.binding.actionProjectionId`),
      declarationSiteId: str(b.declarationSiteId, `${field}.binding.declarationSiteId`),
      serverReferenceId: str(b.serverReferenceId, `${field}.binding.serverReferenceId`),
    }),
  });
}

function ownQuery(value: unknown, field: string): NfQueryStubRowV1 {
  const row = rec(
    value,
    [
      "querySiteId",
      "queryId",
      "queryVersion",
      "sourceServerReferenceId",
      "routerKey",
      "contract",
      "declarationNodeId",
      "callNodeId",
      "constructorSlot",
    ],
    ["sourceLocal", "liveRefreshSlot"],
    field,
  );
  const contract = rec(row.contract, ["arguments", "result"], [], `${field}.contract`);
  return Object.freeze({
    querySiteId: str(row.querySiteId, `${field}.querySiteId`),
    queryId: str(row.queryId, `${field}.queryId`),
    queryVersion: str(row.queryVersion, `${field}.queryVersion`),
    sourceServerReferenceId: str(row.sourceServerReferenceId, `${field}.sourceServerReferenceId`),
    routerKey: str(row.routerKey, `${field}.routerKey`),
    contract: Object.freeze({
      arguments: json(contract.arguments, `${field}.contract.arguments`),
      result: json(contract.result, `${field}.contract.result`),
    }),
    declarationNodeId: b3(row.declarationNodeId, `${field}.declarationNodeId`),
    callNodeId: b3(row.callNodeId, `${field}.callNodeId`),
    constructorSlot: str(row.constructorSlot, `${field}.constructorSlot`),
    ...(Object.hasOwn(row, "sourceLocal")
      ? { sourceLocal: str(row.sourceLocal, `${field}.sourceLocal`) }
      : {}),
    ...(Object.hasOwn(row, "liveRefreshSlot")
      ? { liveRefreshSlot: str(row.liveRefreshSlot, `${field}.liveRefreshSlot`) }
      : {}),
  });
}

const READ_SETTLEMENTS = ["active-key", "ordinary-revalidation"] as const;
const OCCURRENCE_PATH = /^root(?:\.(?:0|[1-9]\d*))+$/u;

function ownRead(value: unknown, field: string): NfQueryReadRowV1 {
  const row = rec(
    value,
    ["queryUseSiteId", "occurrencePath", "queryId", "contract", "delivery"],
    [],
    field,
  );
  const occurrencePath = str(row.occurrencePath, `${field}.occurrencePath`);
  if (!OCCURRENCE_PATH.test(occurrencePath)) refuse("malformed", `${field}.occurrencePath`);
  const contract = rec(row.contract, ["arguments", "result"], [], `${field}.contract`);
  const delivery = rec(row.delivery, ["settlement", "activeLeafRouteIds"], [], `${field}.delivery`);
  const leaves = arr(delivery.activeLeafRouteIds, `${field}.delivery.activeLeafRouteIds`, str);
  if (new Set(leaves).size !== leaves.length)
    refuse("malformed", `${field}.delivery.activeLeafRouteIds`);
  return Object.freeze({
    queryUseSiteId: str(row.queryUseSiteId, `${field}.queryUseSiteId`),
    occurrencePath,
    queryId: str(row.queryId, `${field}.queryId`),
    contract: Object.freeze({
      arguments: json(contract.arguments, `${field}.contract.arguments`),
      result: json(contract.result, `${field}.contract.result`),
    }),
    delivery: Object.freeze({
      settlement: oneOf(delivery.settlement, READ_SETTLEMENTS, `${field}.delivery.settlement`),
      activeLeafRouteIds: Object.freeze(leaves),
    }),
  });
}

function ownServerEntry(value: unknown, field: string): NfServerEntryRowV1 {
  const row = rec(
    value,
    ["entryId", "exportName"],
    ["serverReferenceId", "operationVersion"],
    field,
  );
  return Object.freeze({
    entryId: str(row.entryId, `${field}.entryId`),
    exportName: str(row.exportName, `${field}.exportName`),
    ...(Object.hasOwn(row, "serverReferenceId")
      ? { serverReferenceId: str(row.serverReferenceId, `${field}.serverReferenceId`) }
      : {}),
    ...(Object.hasOwn(row, "operationVersion")
      ? { operationVersion: str(row.operationVersion, `${field}.operationVersion`) }
      : {}),
  });
}

function strings(value: unknown, field: string): readonly string[] {
  return Object.freeze(arr(value, field, str));
}

function ownRoute(value: unknown, field: string): NfServerRouteRowV1 {
  const row = rec(
    value,
    ["path", "handler", "envelope", "params", "projectionVersion"],
    ["capabilityImports", "tableImports", "drizzleOperatorImports"],
    field,
  );
  const handler = rec(row.handler, ["partitionId", "entryId", "id"], [], `${field}.handler`);
  const envelope = rec(row.envelope, ["name", "effects"], [], `${field}.envelope`);
  const optional: Partial<Record<keyof NfServerRouteRowV1, unknown>> = {};
  if (Object.hasOwn(row, "capabilityImports")) {
    optional.capabilityImports = Object.freeze(
      arr(row.capabilityImports, `${field}.capabilityImports`, (item, at) => {
        const r = rec(item, ["local", "path"], ["namespaceExport"], at);
        return Object.freeze({
          local: str(r.local, `${at}.local`),
          path: strings(r.path, `${at}.path`),
          ...(Object.hasOwn(r, "namespaceExport")
            ? { namespaceExport: str(r.namespaceExport, `${at}.namespaceExport`) }
            : {}),
        });
      }),
    );
  }
  if (Object.hasOwn(row, "tableImports")) {
    optional.tableImports = Object.freeze(
      arr(row.tableImports, `${field}.tableImports`, (item, at) => {
        const r = rec(item, ["local", "entity"], ["exported"], at);
        return Object.freeze({
          local: str(r.local, `${at}.local`),
          entity: str(r.entity, `${at}.entity`),
          ...(Object.hasOwn(r, "exported") ? { exported: str(r.exported, `${at}.exported`) } : {}),
        });
      }),
    );
  }
  if (Object.hasOwn(row, "drizzleOperatorImports")) {
    optional.drizzleOperatorImports = Object.freeze(
      arr(row.drizzleOperatorImports, `${field}.drizzleOperatorImports`, (item, at) => {
        const r = rec(item, ["local", "operator"], [], at);
        return Object.freeze({
          local: str(r.local, `${at}.local`),
          operator: str(r.operator, `${at}.operator`),
        });
      }),
    );
  }
  return Object.freeze({
    path: str(row.path, `${field}.path`),
    handler: Object.freeze({
      partitionId: str(handler.partitionId, `${field}.handler.partitionId`),
      entryId: str(handler.entryId, `${field}.handler.entryId`),
      id: str(handler.id, `${field}.handler.id`),
    }),
    envelope: Object.freeze({
      name: str(envelope.name, `${field}.envelope.name`),
      effects: Object.freeze(
        arr(envelope.effects, `${field}.envelope.effects`, (item, at) => json(item, at)),
      ),
    }),
    params: strings(row.params, `${field}.params`),
    projectionVersion: uint(row.projectionVersion, `${field}.projectionVersion`),
    ...optional,
  }) as NfServerRouteRowV1;
}

function ownServerQuery(value: unknown, field: string): NfServerQueryRowV1 {
  const row = rec(
    value,
    [
      "modulePath",
      "exportName",
      "routerKey",
      "queryId",
      "queryVersion",
      "declarationId",
      "sourceServerReferenceId",
      "source",
    ],
    [],
    field,
  );
  const source = rec(
    row.source,
    ["callableId", "declarationId", "modulePath", "exportName"],
    [],
    `${field}.source`,
  );
  return Object.freeze({
    modulePath: path(row.modulePath, `${field}.modulePath`),
    exportName: str(row.exportName, `${field}.exportName`),
    routerKey: str(row.routerKey, `${field}.routerKey`),
    queryId: str(row.queryId, `${field}.queryId`),
    queryVersion: str(row.queryVersion, `${field}.queryVersion`),
    declarationId: str(row.declarationId, `${field}.declarationId`),
    sourceServerReferenceId: str(row.sourceServerReferenceId, `${field}.sourceServerReferenceId`),
    source: Object.freeze({
      callableId: str(source.callableId, `${field}.source.callableId`),
      declarationId: str(source.declarationId, `${field}.source.declarationId`),
      modulePath: path(source.modulePath, `${field}.source.modulePath`),
      exportName: str(source.exportName, `${field}.source.exportName`),
    }),
  });
}

function ownServerRows(value: unknown, field: string): NfServerRowsV1 {
  const row = rec(value, ["entries", "routes", "queries"], [], field);
  return Object.freeze({
    entries: ordered(
      arr(row.entries, `${field}.entries`, ownServerEntry),
      (entry) => [entry.entryId],
      `${field}.entries`,
    ),
    routes: ordered(
      arr(row.routes, `${field}.routes`, ownRoute),
      (route) => [route.path],
      `${field}.routes`,
    ),
    queries: ordered(
      arr(row.queries, `${field}.queries`, ownServerQuery),
      (query) => [query.modulePath, query.exportName],
      `${field}.queries`,
    ),
  });
}

function ownSummaryExport(value: unknown, at: string): NfSummaryExportV1 {
  const r = rec(value, ["name", "bindingKind", "callAbi"], ["asyncServerRoot"], at);
  const bindingKind = oneOf(
    r.bindingKind,
    ["component", "callable", "value"] as const,
    `${at}.bindingKind`,
  );
  const callAbi = oneOf(r.callAbi, EXTERNAL_ABIS, `${at}.callAbi`);
  if ((callAbi === LIVE_VALUE_ABI) !== (bindingKind === "value"))
    refuse("malformed", `${at}.callAbi`);
  const asyncServerRoot = Object.hasOwn(r, "asyncServerRoot");
  if (asyncServerRoot && (r.asyncServerRoot !== true || bindingKind !== "callable"))
    refuse("malformed", `${at}.asyncServerRoot`);
  return Object.freeze({
    name: str(r.name, `${at}.name`),
    bindingKind,
    callAbi,
    ...(asyncServerRoot ? { asyncServerRoot: true as const } : {}),
  });
}

/** The summary's own structure; its agreement with the unit is checked by `ownUnit`. */
function ownSummary(value: unknown, field: string): NfInterfaceSummaryV1 {
  const row = rec(value, ["exports", "owned", "profile", "effects"], [], field);
  return Object.freeze({
    exports: ordered(
      arr(row.exports, `${field}.exports`, ownSummaryExport),
      (entry) => [entry.name],
      `${field}.exports`,
    ),
    owned: ordered(
      arr(row.owned, `${field}.owned`, (item, at) => {
        const r = rec(item, ["localName", "cellKind"], [], at);
        return Object.freeze({
          localName: str(r.localName, `${at}.localName`),
          cellKind: oneOf(r.cellKind, CELL_KINDS, `${at}.cellKind`),
        });
      }),
      (entry) => [entry.localName],
      `${field}.owned`,
    ),
    profile: oneOf(row.profile, PROFILES, `${field}.profile`),
    effects: ordered(
      arr(row.effects, `${field}.effects`, (item, at) => {
        const r = rec(item, ["name", "signature"], [], at);
        return Object.freeze({
          name: str(r.name, `${at}.name`),
          signature: json(r.signature, `${at}.signature`),
        });
      }),
      (entry) => [entry.name],
      `${field}.effects`,
    ),
  });
}

/** A summary states the unit's own exports, owned cells and profile; effects name exports, on the server only. */
function checkSummaryAgreement(unit: NfUnitV1): void {
  const { summary } = unit;
  if (
    summary.exports.length !== unit.exports.length ||
    summary.exports.some((row, at) => row.name !== unit.exports[at]!.exportName)
  ) {
    refuse("malformed", "summary.exports");
  }
  if (
    summary.owned.length !== unit.owned.length ||
    summary.owned.some(
      (row, at) =>
        row.localName !== unit.owned[at]!.localName || row.cellKind !== unit.owned[at]!.cellKind,
    )
  ) {
    refuse("malformed", "summary.owned");
  }
  if (summary.profile !== unit.profile) refuse("malformed", "summary.profile");
  if (unit.projection === "client" && summary.effects.length > 0)
    refuse("malformed", "summary.effects");
  const exported = new Set(summary.exports.map((row) => row.name));
  summary.effects.forEach((row, at) => {
    if (!exported.has(row.name)) refuse("malformed", `summary.effects[${at}].name`);
  });
}

// ── Site rows ───────────────────────────────────────────────────────────────
//
// Problem: a full `AuthoredSiteRosterRow` restates what the unit's module NF already says. Its
// occurrence path names each ancestor's kind and role, `contentId` and `nfKind` are the node at
// that path, the parent refs and `childPath` follow from the other rows' paths, and an element's
// `attributes` are read from its node. Spelled out,
// the rows were most of a client unit's bytes.
//
// Example: the element row `<footer>` at statement 0 > body 2 > statement 0 > value 0 of the
// declaration `Footer` is about 880 bytes in full and `[3,2,"Footer",[0,2,0,0],-12,103,"footer"]`
// on the wire: kind, site number, container, child indexes, span, head.
//
// The wire row keeps what the NF cannot give: the kind, site number, container, child indexes,
// span, a declaration row's declarations and an element row's head. The span is relative: its
// start as a signed offset from the previous row's start (the first row's from 0) and its length,
// so text inserted before a row changes only the rows on either side of the insertion and the
// lengths of the rows around it, and a unit delta copies the rest. Decoding walks the module NF
// along the child indexes and rebuilds the rest; every derived relation is the one
// `validateModuleRelations` (`@karst/atlas`) requires. Encoding rebuilds each row from its wire
// form and refuses a row that does not come back equal, so a producer row the NF does not imply
// is never sent as another row.
//
// A wire declaration ref is its `localName` (module scope) or `[componentName, localName]`;
// its `modulePath` is the unit's path. A container is `null` (the module) or a declaration ref.

type WireDeclarationRef = string | readonly [string, string];
/** @internal */
export type WireSiteRow = readonly unknown[];

const SITE_KINDS = ["declaration", "statement", "block", "element"] as const;
const SITE_NUMBER = /^s(0|[1-9][0-9]*)$/u;

function wireDeclarationRef(
  ref: AuthoredDeclarationRef,
  modulePath: string,
  field: string,
): WireDeclarationRef {
  if (ref.modulePath !== modulePath) refuse("malformed", field);
  return ref.scope === "module" ? ref.localName : [ref.componentName, ref.localName];
}

function wireSiteRow(
  row: AuthoredSiteRosterRow,
  previousStart: number,
  modulePath: string,
  field: string,
): WireSiteRow {
  const site = SITE_NUMBER.exec(row.ref.siteId);
  if (site === null) refuse("malformed", `${field}.ref.siteId`);
  const container = row.ref.container;
  if (container.kind === "module" && container.modulePath !== modulePath)
    refuse("malformed", `${field}.ref.container`);
  const wire: unknown[] = [
    SITE_KINDS.indexOf(row.kind),
    Number(site[1]),
    container.kind === "module"
      ? null
      : wireDeclarationRef(container.declaration, modulePath, `${field}.ref.container`),
    row.occurrencePath.map((step) => step.index),
    row.span.start - previousStart,
    row.span.end - row.span.start,
  ];
  if (row.kind === "declaration")
    wire.push(
      row.declarations.map((ref) => wireDeclarationRef(ref, modulePath, `${field}.declarations`)),
    );
  if (row.kind === "element") wire.push(row.head.kind === "intrinsic" ? row.head.tag : row.head);
  return wire;
}

function ownDeclarationRef(
  value: unknown,
  modulePath: string,
  field: string,
): AuthoredDeclarationRef {
  if (typeof value === "string")
    return Object.freeze({ scope: "module", modulePath, localName: str(value, field) });
  if (!Array.isArray(value) || value.length !== 2) return refuse("malformed", field);
  return Object.freeze({
    scope: "component",
    modulePath,
    componentName: str(value[0], field),
    localName: str(value[1], field),
  });
}

interface ParsedSiteRow {
  readonly item: readonly unknown[];
  readonly kind: (typeof SITE_KINDS)[number];
  readonly ref: AuthoredSiteRef;
  /** `null` for the module, else the JSON text of the container's wire declaration ref. */
  readonly containerKey: string | null;
  readonly path: readonly AuthoredNfPathStep[];
  /** `keys[n]`: the key of the path's first `n` child indexes; `keys[path.length]` is the row's own. */
  readonly keys: readonly string[];
  readonly node: NormNode;
  readonly span: { readonly start: number; readonly end: number };
}

/** A JSON value owned by its caller, frozen in place. */
function frozenJson<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) frozenJson(item);
    Object.freeze(value);
  }
  return value;
}

/**
 * @internal Rebuild the full rows of `value` (wire site rows) against the unit's module NF, in their order.
 * `modulePath` is the unit's path. Only what building needs is checked: the row shape, the site
 * kind and arity, and child indexes within the NF. The rows are the issuer's:
 * `wireSiteRows` proved each one against its validated full row when it was encoded, so the rows
 * are built frozen and adopted as roster snapshots without re-validation.
 */
export function expandSiteRows(
  value: unknown,
  root: NormNode,
  modulePath: string,
): readonly AuthoredSiteRosterRow[] {
  if (!Array.isArray(value)) refuse("malformed", "sites");
  const moduleContainer: AuthoredSiteContainer = Object.freeze({ kind: "module", modulePath });
  const declarationContainers = new Map<string, AuthoredSiteContainer>();
  const byPath = new Map<string, ParsedSiteRow>();
  let previousStart = 0;
  const parsed = value.map((item: unknown, index): ParsedSiteRow => {
    const field = `sites[${index}]`;
    if (!Array.isArray(item) || item.length < 6) refuse("malformed", field);
    const kind = SITE_KINDS[uint(item[0], field)];
    if (
      kind === undefined ||
      item.length !== (kind === "declaration" || kind === "element" ? 7 : 6)
    )
      refuse("malformed", field);
    let container: AuthoredSiteContainer = moduleContainer;
    let containerKey: string | null = null;
    if (item[2] !== null) {
      containerKey = JSON.stringify(item[2]);
      container =
        declarationContainers.get(containerKey) ??
        Object.freeze({
          kind: "declaration",
          declaration: ownDeclarationRef(item[2], modulePath, field),
        });
      declarationContainers.set(containerKey, container);
    }
    if (!Array.isArray(item[3])) refuse("malformed", field);
    const path: AuthoredNfPathStep[] = [];
    const keys = [""];
    let node = root;
    for (const step of item[3] as unknown[]) {
      const at = uint(step, field);
      const role = at < childCount(node) ? schemaChildRole(node, at) : undefined;
      if (role === undefined) refuse("malformed", field);
      path.push(Object.freeze({ parentKind: node.kind as AuthoredNormKind, role, index: at }));
      keys.push(`${keys[keys.length - 1]!}/${at}`);
      node = childAt(node, at);
    }
    // A head is its tag (intrinsic) or a head record.
    if (
      kind === "element" &&
      typeof item[6] !== "string" &&
      (typeof item[6] !== "object" ||
        item[6] === null ||
        Array.isArray(item[6]) ||
        (item[6] as Obj).kind === "intrinsic")
    ) {
      refuse("malformed", field);
    }
    const offset = item[4];
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || previousStart + offset < 0)
      refuse("malformed", field);
    const start = previousStart + offset;
    previousStart = start;
    const parsedRow: ParsedSiteRow = {
      item,
      kind,
      containerKey,
      node,
      keys,
      ref: Object.freeze({ container, siteId: `s${uint(item[1], field)}` }),
      path: Object.freeze(path),
      span: Object.freeze({ start, end: start + uint(item[5], field) }),
    };
    if (byPath.has(keys[path.length]!)) refuse("malformed", field);
    byPath.set(keys[path.length]!, parsedRow);
    return parsedRow;
  });
  const declarationRows = new Map<string, ParsedSiteRow>();
  parsed.forEach((row, index) => {
    if (row.kind !== "declaration") return;
    if (!Array.isArray(row.item[6])) refuse("malformed", `sites[${index}].declarations`);
    for (const ref of row.item[6] as unknown[]) declarationRows.set(JSON.stringify(ref), row);
  });
  return Object.freeze(
    parsed.map((row, index): AuthoredSiteRosterRow => {
      const field = `sites[${index}]`;
      // The nearest indexed ancestor; for an element also the nearest element of its container.
      let sourceParent: ParsedSiteRow | undefined;
      let syntacticParent: ParsedSiteRow | undefined;
      for (let length = row.path.length - 1; length >= 0; length--) {
        const ancestor = byPath.get(row.keys[length]!);
        if (ancestor === undefined) continue;
        sourceParent ??= ancestor;
        if (row.kind !== "element") break;
        if (ancestor.kind === "element" && ancestor.containerKey === row.containerKey) {
          syntacticParent = ancestor;
          break;
        }
      }
      const source = {
        ref: row.ref,
        sourceParent: sourceParent?.ref ?? null,
        occurrencePath: row.path,
        contentId: row.node.id as `b3:${string}`,
        span: row.span,
      };
      let built: AuthoredSiteRosterRow;
      if (row.kind === "declaration") {
        built = {
          ...source,
          kind: row.kind,
          nfKind: row.node.kind as AuthoredDeclarationNormKind,
          declarations: Object.freeze(
            arr(row.item[6], `${field}.declarations`, (ref, at) =>
              ownDeclarationRef(ref, modulePath, at),
            ),
          ),
        };
      } else if (row.kind === "statement") {
        built = { ...source, kind: row.kind, nfKind: row.node.kind as AuthoredStatementNormKind };
      } else if (row.kind === "block") {
        built = { ...source, kind: row.kind };
      } else {
        // A child path runs from the nearest JSX ancestor, else from the container's declaration row.
        let rootLength = 0;
        if (syntacticParent !== undefined) rootLength = syntacticParent.path.length;
        else if (row.containerKey !== null) {
          const owner = declarationRows.get(row.containerKey);
          if (owner === undefined) refuse("malformed", `${field}.ref.container`);
          rootLength = owner.path.length;
        }
        const head =
          typeof row.item[6] === "string"
            ? Object.freeze({ kind: "intrinsic" as const, tag: row.item[6] })
            : frozenJson(row.item[6] as AuthoredElementHead);
        built = {
          ...source,
          kind: row.kind,
          head,
          syntacticParent: syntacticParent?.ref ?? null,
          childPath: Object.freeze(row.path.slice(rootLength)),
          attributes: authoredElementAttributesV1(row.node),
        };
      }
      return adoptTrustedAuthoredSiteRosterRow(Object.freeze(built));
    }),
  );
}

/** @internal The wire rows of `rows` (a unit's rows at `modulePath`), unchecked. */
export function wireSiteRowsOf(
  rows: readonly AuthoredSiteRosterRow[],
  modulePath: string,
): readonly WireSiteRow[] {
  let previousStart = 0;
  return rows.map((row, index) => {
    const wire = wireSiteRow(row, previousStart, modulePath, `sites[${index}]`);
    previousStart = row.span.start;
    return wire;
  });
}

/** The wire rows of `rows`, each checked to rebuild exactly from its wire form against `root`. */
function wireSiteRows(
  rows: readonly AuthoredSiteRosterRow[],
  root: NormNode,
  modulePath: string,
): readonly WireSiteRow[] {
  const wire = wireSiteRowsOf(rows, modulePath);
  const rebuilt = expandSiteRows(wire, root, modulePath);
  rows.forEach((row, index) => {
    if (!canonicalJsonEqual(row, rebuilt[index])) refuse("malformed", `sites[${index}]`);
  });
  return wire;
}

/** @internal */
const UNIT_VALUE_KEYS = [
  "abi",
  "projection",
  "linkingAbi",
  "path",
  "moduleId",
  "imports",
  "profile",
  "body",
  "exports",
  "owned",
  "bindings",
  "environment",
  "initDependencies",
  "dynamicImports",
  "crossHost",
  "operations",
  "queries",
  "actions",
  "reads",
  "server",
  "sites",
  "summary",
] as const;
const UNIT_KEYS = [...UNIT_VALUE_KEYS, "module"] as const;

/** The unit fields `sites` reads: the encoder's full rows, or the decoder's wire rows and module. */
export type UnitSiteReader = (value: unknown, unit: UnitHeader) => readonly AuthoredSiteRosterRow[];

/** What decoding the embedded module reads: the wire module member and the fields it is checked against. */
interface UnitHeader extends Pick<NfUnitV1, "path" | "moduleId" | "body"> {
  readonly module: unknown;
}

/** Encode side: full rows, each validated. */
const fullSiteRows: UnitSiteReader = (value) =>
  Object.freeze(
    arr(value, "sites", (item, at) => {
      try {
        return validateAuthoredSiteRosterRow(item);
      } catch {
        return refuse("malformed", at);
      }
    }),
  );

/**
 * @internal Structural validation of an untrusted unit value; `sites` reads its site rows. A wire
 * value carries the `module` member, which `sites` decodes; an in-memory value has none.
 */
export function ownUnit(value: unknown, sites: UnitSiteReader, wire: boolean): NfUnitV1 {
  abiOf(value, [NF_UNIT_ABI], "unit");
  const row = rec(value, wire ? UNIT_KEYS : UNIT_VALUE_KEYS, [], "unit");
  const projection = oneOf(row.projection, PROJECTIONS, "projection");
  const unitPath = path(row.path, "path");
  const moduleId = b3(row.moduleId, "moduleId");
  if (!Array.isArray(row.body)) refuse("malformed", "body");
  const body = arr(row.body, "body", uint);
  for (let index = 1; index < body.length; index++) {
    if (body[index - 1]! >= body[index]!) refuse("noncanonical", "body");
  }
  const crossHost = ordered(
    arr(row.crossHost, "crossHost", ownCrossHost),
    (r) => [r.localSlot],
    "crossHost",
  );
  const operations = ordered(
    arr(row.operations, "operations", ownOperation),
    (r) => [r.serverReferenceId],
    "operations",
  );
  const queries = ordered(arr(row.queries, "queries", ownQuery), (r) => [r.queryId], "queries");
  const actions = ordered(
    arr(row.actions, "actions", ownAction),
    (r) => [r.declarationNodeId],
    "actions",
  );
  const reads = ordered(arr(row.reads, "reads", ownRead), (r) => [r.queryUseSiteId], "reads");
  const server = row.server === null ? null : ownServerRows(row.server, "server");
  if (
    projection === "client"
      ? server !== null
      : server === null ||
        crossHost.length + operations.length + queries.length + actions.length + reads.length > 0
  ) {
    refuse("malformed", "server");
  }
  // A server unit owns the query rows of its own entries, whichever module declares the query.
  if (server !== null) {
    const entryIds = new Set(server.entries.map((entry) => entry.entryId));
    server.queries.forEach((query, index) => {
      if (query.source.modulePath !== row.path || !entryIds.has(query.source.callableId))
        refuse("malformed", `server.queries[${index}].source`);
    });
  }
  const operationIds = new Set(operations.map((operation) => operation.serverReferenceId));
  const queryIds = new Set(queries.map((query) => query.queryId));
  crossHost.forEach((link, index) => {
    if (link.call.kind === "operation" && !operationIds.has(link.call.serverReferenceId))
      refuse("malformed", `crossHost[${index}].call.serverReferenceId`);
    if (link.call.kind === "query" && !queryIds.has(link.call.queryId))
      refuse("malformed", `crossHost[${index}].call.queryId`);
  });
  const unit: NfUnitV1 = Object.freeze({
    abi: literal(row.abi, NF_UNIT_ABI, "abi"),
    projection,
    linkingAbi: oneOf(row.linkingAbi, LINKING_ABIS, "linkingAbi"),
    path: unitPath,
    moduleId,
    imports: ordered(arr(row.imports, "imports", ownImport), (r) => [r.local], "imports"),
    profile: oneOf(row.profile, PROFILES, "profile"),
    body: Object.freeze(body),
    exports: ordered(
      arr(row.exports, "exports", (item, at) => {
        const r = rec(item, ["exportName", "localName"], [], at);
        return Object.freeze({
          exportName: str(r.exportName, `${at}.exportName`),
          localName: str(r.localName, `${at}.localName`),
        });
      }),
      (r) => [r.exportName],
      "exports",
    ),
    owned: ordered(
      arr(row.owned, "owned", (item, at) => {
        const r = rec(item, ["localName", "nodeId", "cellKind", "hoisted"], [], at);
        return Object.freeze({
          localName: str(r.localName, `${at}.localName`),
          nodeId: b3(r.nodeId, `${at}.nodeId`),
          cellKind: oneOf(r.cellKind, CELL_KINDS, `${at}.cellKind`),
          hoisted: bool(r.hoisted, `${at}.hoisted`),
        });
      }),
      (r) => [r.localName],
      "owned",
    ),
    bindings: Object.freeze(arr(row.bindings, "bindings", ownBinding)),
    environment: ordered(
      arr(row.environment, "environment", (item, at) => {
        const r = rec(
          item,
          ["localSlot", "localName", "specifier", "importedName", "bindingClass"],
          [],
          at,
        );
        return Object.freeze({
          localSlot: str(r.localSlot, `${at}.localSlot`),
          localName: str(r.localName, `${at}.localName`),
          specifier: str(r.specifier, `${at}.specifier`),
          importedName: str(r.importedName, `${at}.importedName`),
          bindingClass: oneOf(r.bindingClass, BINDING_CLASSES, `${at}.bindingClass`),
        });
      }),
      (r) => [r.localSlot],
      "environment",
    ),
    initDependencies: Object.freeze(arr(row.initDependencies, "initDependencies", path)),
    dynamicImports: ordered(
      arr(row.dynamicImports, "dynamicImports", (item, at) => {
        const r = rec(item, ["specifier", "modulePath"], [], at);
        return Object.freeze({
          specifier: str(r.specifier, `${at}.specifier`),
          modulePath: path(r.modulePath, `${at}.modulePath`),
        });
      }),
      (r) => [r.specifier],
      "dynamicImports",
    ),
    crossHost,
    operations,
    queries,
    actions,
    reads,
    server,
    sites: sites(row.sites, { path: unitPath, module: row.module, moduleId, body }),
    summary: ownSummary(row.summary, "summary"),
  });
  // Site rows are client facts. A server unit carries none, so its wire value is its value plus
  // the wire module.
  if (projection === "server" && unit.sites.length > 0) refuse("malformed", "sites");
  checkSummaryAgreement(unit);
  return unit;
}

/** @internal Canonical row order for the keyed arrays of a unit, for the encode side. */
export function canonicalUnitOrder(unit: NfUnitV1): NfUnitV1 {
  const server = unit.server;
  return {
    ...unit,
    imports: sortedBy(unit.imports, (r) => [r.local]),
    exports: sortedBy(unit.exports, (r) => [r.exportName]),
    owned: sortedBy(unit.owned, (r) => [r.localName]),
    dynamicImports: sortedBy(unit.dynamicImports, (r) => [r.specifier]),
    environment: sortedBy(unit.environment, (r) => [r.localSlot]),
    crossHost: sortedBy(unit.crossHost, (r) => [r.localSlot]),
    operations: sortedBy(unit.operations, (r) => [r.serverReferenceId]),
    queries: sortedBy(unit.queries, (r) => [r.queryId]),
    actions: sortedBy(unit.actions, (r) => [r.declarationNodeId]),
    reads: sortedBy(unit.reads, (r) => [r.queryUseSiteId]),
    server:
      server === null || typeof server !== "object"
        ? server
        : {
            entries: sortedBy(server.entries, (r) => [r.entryId]),
            routes: sortedBy(server.routes, (r) => [r.path]),
            queries: sortedBy(server.queries, (r) => [r.modulePath, r.exportName]),
          },
    summary:
      unit.summary === null || typeof unit.summary !== "object"
        ? unit.summary
        : {
            ...unit.summary,
            exports: sortedBy(unit.summary.exports, (r) => [r.name]),
            owned: sortedBy(unit.summary.owned, (r) => [r.localName]),
            effects: sortedBy(unit.summary.effects, (r) => [r.name]),
          },
  };
}

// ── NF record ──────────────────────────────────────────────────────────

function ownMeteredPosture(value: unknown, field: string): MeteredResourcePosture {
  const row = rec(value, ["fuel", "allocation", "deadlineMs", "nfMetering"], [], field);
  return Object.freeze({
    fuel: uint(row.fuel, `${field}.fuel`),
    allocation: uint(row.allocation, `${field}.allocation`),
    deadlineMs: uint(row.deadlineMs, `${field}.deadlineMs`),
    nfMetering: literal(row.nfMetering, "deterministic", `${field}.nfMetering`),
  });
}

function ownStrictPosture(value: unknown, field: string): ResourcePosture {
  const row = rec(
    value,
    ["fuel", "allocation", "deadlineMs", "nfMetering", "externalMetering"],
    [],
    field,
  );
  return Object.freeze({
    fuel: uint(row.fuel, `${field}.fuel`),
    allocation: uint(row.allocation, `${field}.allocation`),
    deadlineMs: uint(row.deadlineMs, `${field}.deadlineMs`),
    nfMetering: oneOf(
      row.nfMetering,
      ["deterministic", "disabled"] as const,
      `${field}.nfMetering`,
    ),
    externalMetering: literal(
      row.externalMetering,
      "worker-ops-ceilings-only",
      `${field}.externalMetering`,
    ),
  });
}

function ownRelaxedProfile(value: unknown, field: string): RelaxedNfExecutionProfile {
  const row = rec(
    value,
    [
      "id",
      "projection",
      "interpreterAbi",
      "crossing",
      "externalCallAbi",
      "liveValueAbi",
      "activationResources",
      "invocationResources",
    ],
    [],
    field,
  );
  if (row.id !== RELAXED_PROFILE_ID) refuse("unsupported-abi", `${field}.id`);
  return Object.freeze({
    id: RELAXED_PROFILE_ID,
    projection: oneOf(row.projection, PROJECTIONS, `${field}.projection`),
    interpreterAbi: str(row.interpreterAbi, `${field}.interpreterAbi`),
    crossing: literal(row.crossing, "relaxed", `${field}.crossing`),
    externalCallAbi: literal(row.externalCallAbi, CALL_ABI, `${field}.externalCallAbi`),
    liveValueAbi: literal(row.liveValueAbi, LIVE_VALUE_ABI, `${field}.liveValueAbi`),
    activationResources: ownMeteredPosture(row.activationResources, `${field}.activationResources`),
    invocationResources: ownMeteredPosture(row.invocationResources, `${field}.invocationResources`),
  });
}

function ownStrictProfile(value: unknown, field: string): NfExecutionProfile {
  const row = rec(
    value,
    [
      "id",
      "interpreterAbi",
      "workerEnvironmentAbi",
      "externalCallAbi",
      "projection",
      "interpreterAmbientAuthority",
      "externalTargetTrust",
      "capabilityPolicyId",
      "activationResources",
      "invocationResources",
    ],
    [],
    field,
  );
  return Object.freeze({
    id: literal(row.id, "bounded-nf/server-v1", `${field}.id`),
    interpreterAbi: str(row.interpreterAbi, `${field}.interpreterAbi`),
    workerEnvironmentAbi: str(row.workerEnvironmentAbi, `${field}.workerEnvironmentAbi`),
    externalCallAbi: literal(row.externalCallAbi, CALL_ABI, `${field}.externalCallAbi`),
    projection: literal(row.projection, "server", `${field}.projection`),
    interpreterAmbientAuthority: literal(
      row.interpreterAmbientAuthority,
      "none",
      `${field}.interpreterAmbientAuthority`,
    ),
    externalTargetTrust: literal(
      row.externalTargetTrust,
      "permissive-server-module",
      `${field}.externalTargetTrust`,
    ),
    capabilityPolicyId: str(row.capabilityPolicyId, `${field}.capabilityPolicyId`),
    activationResources: ownStrictPosture(row.activationResources, `${field}.activationResources`),
    invocationResources: ownStrictPosture(row.invocationResources, `${field}.invocationResources`),
  });
}

function ownRecordProfile(value: unknown, field: string): NfRecordProfileV1 {
  const row = rec(
    value,
    ["id", "projection", "sourceOwner", "defaults", "programProfile", "relaxed", "strict"],
    [],
    field,
  );
  const defaults = rec(
    row.defaults,
    ["defaultExecutor", "interpreterProfile"],
    [],
    `${field}.defaults`,
  );
  return Object.freeze({
    id: literal(row.id, "unified-interpreter/v1", `${field}.id`),
    projection: oneOf(row.projection, PROJECTIONS, `${field}.projection`),
    sourceOwner: oneOf(row.sourceOwner, ["project", "program"] as const, `${field}.sourceOwner`),
    defaults: Object.freeze({
      defaultExecutor:
        parseHostExecutorsV1(defaults.defaultExecutor) ??
        refuse("malformed", `${field}.defaults.defaultExecutor`),
      interpreterProfile: oneOf(
        defaults.interpreterProfile,
        PROFILES,
        `${field}.defaults.interpreterProfile`,
      ),
    }),
    programProfile:
      row.programProfile === null
        ? null
        : oneOf(row.programProfile, PROFILES, `${field}.programProfile`),
    relaxed: ownRelaxedProfile(row.relaxed, `${field}.relaxed`),
    strict: ownStrictProfile(row.strict, `${field}.strict`),
  });
}

function ownExternalTarget(value: unknown, field: string): NfExternalTargetRowV1 {
  const row = rec(
    value,
    ["slot", "target", "targetModulePath", "exportName", "bindingKind", "callAbi"],
    [],
    field,
  );
  const kind =
    typeof row.target === "object" && row.target !== null ? (row.target as Obj).kind : undefined;
  let target: NfExternalTargetRowV1["target"];
  if (kind === "same-image") {
    const t = rec(row.target, ["kind", "partitionId"], [], `${field}.target`);
    target = Object.freeze({
      kind,
      partitionId: str(t.partitionId, `${field}.target.partitionId`),
    });
  } else if (kind === "external-image") {
    const t = rec(row.target, ["kind", "partitionId", "releaseImageId"], [], `${field}.target`);
    if (!isReleaseImageId(t.releaseImageId)) refuse("malformed", `${field}.target.releaseImageId`);
    target = Object.freeze({
      kind,
      partitionId: str(t.partitionId, `${field}.target.partitionId`),
      releaseImageId: t.releaseImageId,
    });
  } else {
    return refuse("malformed", `${field}.target.kind`);
  }
  return Object.freeze({
    slot: str(row.slot, `${field}.slot`),
    target,
    targetModulePath: path(row.targetModulePath, `${field}.targetModulePath`),
    exportName: str(row.exportName, `${field}.exportName`),
    bindingKind: oneOf(row.bindingKind, ["component", "value"] as const, `${field}.bindingKind`),
    callAbi: oneOf(row.callAbi, EXTERNAL_ABIS, `${field}.callAbi`),
  });
}

function ownHostBinding(value: unknown, field: string): SharedHostBinding {
  const row = rec(
    value,
    ["slot", "installedLibraryId", "specifier", "exportName", "profile", "operation", "adapter"],
    [],
    field,
  );
  return Object.freeze({
    slot: str(row.slot, `${field}.slot`),
    installedLibraryId: str(row.installedLibraryId, `${field}.installedLibraryId`),
    specifier: str(row.specifier, `${field}.specifier`),
    exportName: str(row.exportName, `${field}.exportName`),
    profile: oneOf(row.profile, PROFILES, `${field}.profile`),
    operation: oneOf(row.operation, ["call", "data", "live"] as const, `${field}.operation`),
    adapter: oneOf(row.adapter, ["strict-data/v1", "relaxed-live/v1"] as const, `${field}.adapter`),
  });
}

function ownCallGrant(value: unknown, field: string): SharedCallGrant {
  const row = rec(value, ["from", "to", "targetNodeId", "operation", "adapter"], [], field);
  return Object.freeze({
    from: ownBindingRef(row.from, `${field}.from`),
    to: ownBindingRef(row.to, `${field}.to`),
    targetNodeId: b3(row.targetNodeId, `${field}.targetNodeId`),
    operation: literal(row.operation, "call", `${field}.operation`),
    adapter: literal(row.adapter, "strict-data/v1", `${field}.adapter`),
  });
}

/** @internal */
export const RECORD_KEYS = [
  "abi",
  "projection",
  "partitionId",
  "linkingAbi",
  "linkerAbi",
  "profile",
  "units",
  "entries",
  "externalTargets",
  "partitionDependencyEdges",
  "hostBindings",
  "callGrants",
  "initialization",
  "siteRosterId",
] as const;

/** Keys a record root carries only when set (`NfRecordV1.commit`, `NfRecordV1.attachmentHooks`). */
const RECORD_OPTIONAL_KEYS = ["commit", "attachmentHooks"] as const;

/** The stored root's keys: the record's, with `bindingParts` in place of `hostBindings`. */
const RECORD_ROOT_KEYS = RECORD_KEYS.map((key) => (key === "hostBindings" ? "bindingParts" : key));

/**
 * The module a host-binding row belongs to: the importing module its slot names. Slots are
 * `<path>#<local>` (application) or `environment:<path>#<local>` (program); a local name has no `#`.
 */
export function nfHostBindingModulePathV1(slot: string): string {
  const end = slot.lastIndexOf("#");
  const head = end < 0 ? slot : slot.slice(0, end);
  return head.startsWith("environment:") ? head.slice("environment:".length) : head;
}

/** Whether two host-binding rows hold the same seven fields. */
export function sameHostBindingV1(left: SharedHostBinding, right: SharedHostBinding): boolean {
  return (
    left === right ||
    (left.slot === right.slot &&
      left.installedLibraryId === right.installedLibraryId &&
      left.specifier === right.specifier &&
      left.exportName === right.exportName &&
      left.profile === right.profile &&
      left.operation === right.operation &&
      left.adapter === right.adapter)
  );
}

/** One module's encoded host-binding part. */
interface EncodedBindingPartV1 {
  readonly rows: readonly SharedHostBinding[];
  readonly ref: NfRecordBindingPartRefV1;
  readonly bytes: Uint8Array;
}

/** A record's host-binding parts, and the owned host-binding table they encode. */
interface EncodedBindingPartsV1 {
  readonly hostBindings: readonly SharedHostBinding[];
  readonly refs: readonly NfRecordBindingPartRefV1[];
  readonly parts: ReadonlyMap<`b3:${string}`, Uint8Array>;
  readonly modules: ReadonlyMap<string, EncodedBindingPartV1>;
}

/**
 * The record's host-binding rows grouped into one part per module, by module path. Each part's
 * bytes include its module path, so equal rows of two modules are two parts. A module whose rows
 * equal its rows in `previous` takes that part; `previous`'s own table (a successor that kept the
 * host-binding table) takes every part.
 */
function encodedBindingParts(
  hostBindings: readonly SharedHostBinding[],
  field: string,
  previous?: EncodedBindingPartsV1,
): EncodedBindingPartsV1 {
  if (previous?.hostBindings === hostBindings) return previous;
  const byModule = new Map<string, SharedHostBinding[]>();
  for (const row of hostBindings) {
    const modulePath = nfHostBindingModulePathV1(row.slot);
    path(modulePath, `${field}.hostBindings.slot`);
    const rows = byModule.get(modulePath);
    if (rows === undefined) byModule.set(modulePath, [row]);
    else rows.push(row);
  }
  const refs: NfRecordBindingPartRefV1[] = [];
  const parts = new Map<`b3:${string}`, Uint8Array>();
  const modules = new Map<string, EncodedBindingPartV1>();
  for (const modulePath of [...byModule.keys()].sort(canonicalBytewiseCompare)) {
    const rows = byModule.get(modulePath)!;
    const before = previous?.modules.get(modulePath);
    let part: EncodedBindingPartV1;
    if (
      before !== undefined &&
      before.rows.length === rows.length &&
      before.rows.every((row, index) => sameHostBindingV1(row, rows[index]!))
    ) {
      part = before;
    } else {
      const bytes = canonicalJsonBytes({ domain: NF_RECORD_BINDINGS_DOMAIN, modulePath, rows });
      encodedRecordBytes += bytes.length;
      const partId = hashCanonicalId("b3:", bytes) as `b3:${string}`;
      // Hashed here to its id and never written: delivery and history take it unhashed.
      bindContentIdToBytes(bytes, partId);
      part = {
        rows,
        ref: ownedPart("bindingParts", Object.freeze({ path: modulePath, partId })),
        bytes,
      };
    }
    refs.push(part.ref);
    parts.set(part.ref.partId, part.bytes);
    modules.set(modulePath, part);
  }
  return { hostBindings, refs: ownedPart("bindingParts", Object.freeze(refs)), parts, modules };
}

function readPart(
  parts: NfRecordPartReaderV1 | undefined,
  partId: `b3:${string}`,
): Uint8Array | string | object {
  const found =
    parts === undefined
      ? undefined
      : typeof parts === "function"
        ? parts(partId)
        : parts.get(partId);
  if (found === undefined) throw new NfRecordPartMissingError(partId);
  return found;
}

/**
 * A stored root value expanded with its parts into the record value. Under `verify: "stored"` each
 * part must be canonical and hash to its id. A part names one module, holds only that module's rows
 * (strictly ordered, at least one), and parts are ordered by path, so a root and its parts expand
 * to exactly one record and re-encode to themselves.
 */
function expandNfRecordRoot(
  value: unknown,
  parts: NfRecordPartReaderV1 | undefined,
  verify: NfDecodeOptionsV1["verify"],
  field: string,
): Obj {
  abiOf(value, [NF_RECORD_ABI], field);
  const row = rec(value, RECORD_ROOT_KEYS, RECORD_OPTIONAL_KEYS, field);
  const refs = ordered(
    arr(row.bindingParts, `${field}.bindingParts`, (item, at) => {
      const ref = rec(item, ["path", "partId"], [], at);
      return Object.freeze({
        path: path(ref.path, `${at}.path`),
        partId: b3(ref.partId, `${at}.partId`),
      });
    }),
    (ref) => [ref.path],
    `${field}.bindingParts`,
  );
  const hostBindings: SharedHostBinding[] = [];
  refs.forEach((ref, index) => {
    const at = `${field}.bindingParts[${index}]`;
    const input = readPart(parts, ref.partId);
    const part = parseInput(input, { verify }, at);
    if (verify === "stored") {
      const bytes =
        input instanceof Uint8Array
          ? input
          : typeof input === "string"
            ? new TextEncoder().encode(input)
            : canonicalJsonBytes(part);
      if (hashCanonicalId("b3:", bytes) !== ref.partId) refuse("id-mismatch", `${at}.partId`);
    }
    const partRow = rec(part, ["domain", "modulePath", "rows"], [], at);
    literal(partRow.domain, NF_RECORD_BINDINGS_DOMAIN, `${at}.domain`);
    if (partRow.modulePath !== ref.path) refuse("malformed", `${at}.modulePath`);
    const rows = ordered(
      arr(partRow.rows, `${at}.rows`, ownHostBinding),
      (r) => [r.slot, r.profile],
      `${at}.rows`,
    );
    if (rows.length === 0) refuse("malformed", `${at}.rows`);
    for (const binding of rows) {
      if (nfHostBindingModulePathV1(binding.slot) !== ref.path) refuse("malformed", `${at}.rows`);
      hostBindings.push(binding);
    }
  });
  const { bindingParts: _parts, ...rest } = row;
  return {
    ...rest,
    hostBindings: sortedBy(hostBindings, (r) => [r.slot, r.profile]),
  };
}

/** What `ownNfRecord` owns: one keyed table's rows and arrays, the profile, the initialization order. */
type OwnedRecordPart =
  | "units"
  | "entries"
  | "externalTargets"
  | "partitionDependencyEdges"
  | "hostBindings"
  | "callGrants"
  | "profile"
  | "initialization"
  | "bindingParts";

/**
 * Values `ownNfRecord` validated and froze (when asked to keep them), by the part they were
 * validated as. A later record that holds one of them (a successor built from its predecessor's
 * rows) passes it as is: a frozen value cannot change, so it is still valid. Its canonical text is
 * kept with it (`ownedPartText`). Only encoding (`ownedNfRecordBytes`, a successor rebuild included)
 * keeps rows; a decode registers nothing, and a rebuild from a decoded basis validates and encodes
 * that basis's rows once, keeping them for the next rebuild.
 */
const OWNED_RECORD_PARTS = new WeakMap<object, OwnedRecordPart>();

function ownedPart<T extends object>(part: OwnedRecordPart, value: T): T {
  OWNED_RECORD_PARTS.set(value, part);
  return value;
}

/** Whether `value` is an array or row `ownNfRecord` already owns as `part`. */
function ownedAs(value: unknown, part: OwnedRecordPart): boolean {
  return typeof value === "object" && value !== null && OWNED_RECORD_PARTS.get(value) === part;
}

/**
 * One keyed table. With `keep`, an array already owned as `part` passes as is, an owned row passes
 * as is, and new rows and the table are registered; without it every row is validated and nothing
 * is registered. The rows must be strictly increasing by `keyOf`.
 */
function ownRecordTable<T extends object>(
  value: unknown,
  field: string,
  part: OwnedRecordPart,
  keep: boolean,
  own: (item: unknown, at: string) => T,
  keyOf: (row: T) => Key,
  /** A check of each row against the rest of the record, owned or not, before the order check. */
  check?: (row: T, index: number) => void,
): readonly T[] {
  if (keep && ownedAs(value, part)) {
    if (check !== undefined) (value as readonly T[]).forEach(check);
    return value as readonly T[];
  }
  if (!Array.isArray(value)) refuse("malformed", field);
  const rows: T[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index];
    let row: T;
    if (!keep) row = own(item, `${field}[${index}]`);
    else if (ownedAs(item, part)) row = item as T;
    else row = ownedPart(part, own(item, `${field}[${index}]`));
    check?.(row, index);
    rows.push(row);
  }
  const table = ordered(rows, keyOf, field);
  return keep ? ownedPart(part, table) : table;
}

function ownUnitRef(item: unknown, at: string): NfRecordUnitRefV1 {
  const r = rec(item, ["path", "unitId"], [], at);
  return Object.freeze({
    path: path(r.path, `${at}.path`),
    unitId: b3(r.unitId, `${at}.unitId`) as NfUnitId,
  });
}

function ownRecordEntry(item: unknown, at: string): NfRecordEntryV1 {
  const r = rec(item, ["entryId", "modulePath", "exportName", "callAbi"], [], at);
  return Object.freeze({
    entryId: str(r.entryId, `${at}.entryId`),
    modulePath: path(r.modulePath, `${at}.modulePath`),
    exportName: str(r.exportName, `${at}.exportName`),
    callAbi: literal(r.callAbi, CALL_ABI, `${at}.callAbi`),
  });
}

function ownDependencyEdge(
  item: unknown,
  at: string,
): NfRecordV1["partitionDependencyEdges"][number] {
  const r = rec(item, ["fromPartitionId", "toPartitionId"], [], at);
  return Object.freeze({
    fromPartitionId: str(r.fromPartitionId, `${at}.fromPartitionId`),
    toPartitionId: str(r.toPartitionId, `${at}.toPartitionId`),
  });
}

/**
 * @internal Validate an untrusted NF record value; used by the successor decoder too. With `keep`,
 * rows and tables an earlier keeping call owned pass as they are (`OWNED_RECORD_PARTS`) and new
 * ones are registered, so a successor that keeps its predecessor's rows validates only its new
 * ones; the checks across tables (entries and the initialization order name units) always run.
 */
export function ownNfRecord(value: unknown, field = "record", keep = false): NfRecordV1 {
  abiOf(value, [NF_RECORD_ABI], field);
  const row = rec(value, RECORD_KEYS, RECORD_OPTIONAL_KEYS, field);
  if (row.linkerAbi !== LINKER_ABI) refuse("unsupported-abi", `${field}.linkerAbi`);
  if (
    typeof row.linkingAbi === "string" &&
    !(LINKING_ABIS as readonly string[]).includes(row.linkingAbi)
  ) {
    refuse("unsupported-abi", `${field}.linkingAbi`);
  }
  const projection = oneOf(row.projection, PROJECTIONS, `${field}.projection`);
  let profile: NfRecordProfileV1;
  if (!keep) profile = ownRecordProfile(row.profile, `${field}.profile`);
  else if (ownedAs(row.profile, "profile")) profile = row.profile as NfRecordProfileV1;
  else profile = ownedPart("profile", ownRecordProfile(row.profile, `${field}.profile`));
  if (profile.projection !== projection) refuse("malformed", `${field}.profile.projection`);
  const units = ownRecordTable(row.units, `${field}.units`, "units", keep, ownUnitRef, (r) => [
    r.path,
  ]);
  const unitPaths = new Set<string>();
  for (const unit of units) unitPaths.add(unit.path);
  const entries = ownRecordTable(
    row.entries,
    `${field}.entries`,
    "entries",
    keep,
    ownRecordEntry,
    (r) => [r.entryId],
    (entry, index) => {
      if (!unitPaths.has(entry.modulePath))
        refuse("malformed", `${field}.entries[${index}].modulePath`);
    },
  );
  let initialization: readonly string[];
  if (keep && ownedAs(row.initialization, "initialization")) {
    initialization = row.initialization as readonly string[];
    initialization.forEach((modulePath, index) => {
      if (!unitPaths.has(modulePath)) refuse("malformed", `${field}.initialization[${index}]`);
    });
  } else {
    const paths = arr(row.initialization, `${field}.initialization`, (item, at) => {
      const modulePath = path(item, at);
      if (!unitPaths.has(modulePath)) refuse("malformed", at);
      return modulePath;
    });
    if (new Set(paths).size !== paths.length) refuse("noncanonical", `${field}.initialization`);
    initialization = Object.freeze(paths);
    if (keep) ownedPart("initialization", initialization);
  }
  return Object.freeze({
    abi: literal(row.abi, NF_RECORD_ABI, `${field}.abi`),
    projection,
    partitionId: str(row.partitionId, `${field}.partitionId`),
    linkingAbi: oneOf(row.linkingAbi, LINKING_ABIS, `${field}.linkingAbi`),
    linkerAbi: LINKER_ABI,
    profile,
    units,
    entries,
    externalTargets: ownRecordTable(
      row.externalTargets,
      `${field}.externalTargets`,
      "externalTargets",
      keep,
      ownExternalTarget,
      (r) => [r.slot],
    ),
    partitionDependencyEdges: ownRecordTable(
      row.partitionDependencyEdges,
      `${field}.partitionDependencyEdges`,
      "partitionDependencyEdges",
      keep,
      ownDependencyEdge,
      (r) => [r.fromPartitionId, r.toPartitionId],
    ),
    hostBindings: ownRecordTable(
      row.hostBindings,
      `${field}.hostBindings`,
      "hostBindings",
      keep,
      ownHostBinding,
      (r) => [r.slot, r.profile],
    ),
    callGrants: ownRecordTable(
      row.callGrants,
      `${field}.callGrants`,
      "callGrants",
      keep,
      ownCallGrant,
      (r) => [r.from.modulePath, r.from.localName],
    ),
    initialization,
    siteRosterId: row.siteRosterId === null ? null : b3(row.siteRosterId, `${field}.siteRosterId`),
    ...(Object.hasOwn(row, "commit")
      ? {
          commit:
            projection === "server"
              ? literal(row.commit, "autocommit", `${field}.commit`)
              : refuse("malformed", `${field}.commit`),
        }
      : {}),
    ...(Object.hasOwn(row, "attachmentHooks")
      ? {
          attachmentHooks:
            projection === "client" && row.attachmentHooks === true
              ? (true as const)
              : refuse("malformed", `${field}.attachmentHooks`),
        }
      : {}),
  });
}

/** @internal The keyed row tables of an NF record, each with its row key. */
export const RECORD_ROW_KEYS: Readonly<
  Record<
    | "units"
    | "entries"
    | "externalTargets"
    | "partitionDependencyEdges"
    | "hostBindings"
    | "callGrants",
    (row: any) => Key
  >
> = Object.freeze({
  units: (r: NfRecordUnitRefV1) => [r.path],
  entries: (r: NfRecordEntryV1) => [r.entryId],
  externalTargets: (r: NfExternalTargetRowV1) => [r.slot],
  partitionDependencyEdges: (r: NfRecordV1["partitionDependencyEdges"][number]) => [
    r.fromPartitionId,
    r.toPartitionId,
  ],
  hostBindings: (r: SharedHostBinding) => [r.slot, r.profile],
  callGrants: (r: SharedCallGrant) => [r.from.modulePath, r.from.localName],
});

/** Whether `rows` is strictly increasing by `keyOf`; a non-array is left to validation. */
function inKeyOrder(rows: unknown, keyOf: (row: any) => Key): boolean {
  if (!Array.isArray(rows)) return true;
  for (let index = 1; index < rows.length; index++)
    if (compareKeys(keyOf(rows[index - 1]), keyOf(rows[index])) >= 0) return false;
  return true;
}

/** Each keyed table in canonical order: an owned or already ordered table as is, else a sorted copy. */
function canonicalRecordOrder(record: NfRecordV1): NfRecordV1 {
  const sorted: Record<string, unknown> = { ...record };
  for (const [table, keyOf] of Object.entries(RECORD_ROW_KEYS)) {
    const rows = (record as unknown as Obj)[table] as readonly unknown[];
    if (!ownedAs(rows, table as OwnedRecordPart) && !inKeyOrder(rows, keyOf))
      sorted[table] = sortedBy(rows, keyOf);
  }
  return sorted as unknown as NfRecordV1;
}

/**
 * The canonical JSON text of an owned record part, kept with it: owned parts are frozen, so the
 * text cannot go stale. An owned array is the join of its rows' texts, so a successor table that
 * keeps its predecessor's rows encodes only its new rows. Other values are encoded in full.
 */
const OWNED_PART_TEXT = new WeakMap<object, string>();
/**
 * What one record encoding encoded afresh: its new parts' texts and host-binding part bytes (the
 * text is ASCII but for string contents).
 */
let encodedRecordBytes = 0;
function recordPartText(value: unknown): string {
  if (typeof value !== "object" || value === null) {
    const text = canonicalJsonText(value);
    encodedRecordBytes += text.length;
    return text;
  }
  const known = OWNED_PART_TEXT.get(value);
  if (known !== undefined) return known;
  const owned = OWNED_RECORD_PARTS.has(value);
  let text: string;
  if (owned && Array.isArray(value)) {
    text = "[";
    for (let index = 0; index < value.length; index += 1)
      text += `${index > 0 ? "," : ""}${recordPartText(value[index])}`;
    text += "]";
  } else {
    text = canonicalJsonText(value);
    encodedRecordBytes += text.length;
  }
  if (owned) OWNED_PART_TEXT.set(value, text);
  return text;
}

const RECORD_TEXT_ENCODER = new TextEncoder();

/**
 * The stored root bytes of an owned record: canonical JSON with `bindingParts` in place of
 * `hostBindings`, written from each part's kept text (`recordPartText`). The root's keys are ASCII,
 * so code-unit order is canonical order. Under `KARST_REUSE_ASSERT=assert` the text must equal a
 * whole encoding.
 */
function recordRootBytes(owned: NfRecordV1, refs: readonly NfRecordBindingPartRefV1[]): Uint8Array {
  const { hostBindings: _rows, ...rest } = owned;
  const root: Obj = { ...rest, bindingParts: refs };
  const keys = Object.keys(root).sort();
  let text = "{";
  for (let index = 0; index < keys.length; index += 1)
    text += `${index > 0 ? "," : ""}${JSON.stringify(keys[index])}:${recordPartText(root[keys[index]!])}`;
  text += "}";
  if (reuseAssertEnabled() && text !== canonicalJsonText(root))
    throw new Error(
      "an NF record root written from kept part texts differs from a whole encoding (KARST_REUSE_ASSERT)",
    );
  return RECORD_TEXT_ENCODER.encode(text);
}

// ── Parsing and verification ────────────────────────────────────────────────

const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Parse `input` once. Bytes and text are JSON; under `verify: "stored"` they must also be exactly
 * the canonical encoding of what they parse to. A parsed value passes through untouched.
 * @internal
 */
export function parseInput(
  input: Uint8Array | string | object,
  options: NfDecodeOptionsV1,
  field: string,
): unknown {
  if (options.verify !== "stored" && options.verify !== "issuer") refuse("malformed", field);
  if (typeof input !== "string" && !(input instanceof Uint8Array)) {
    if (Object.prototype.toString.call(input) === "[object Uint8Array]")
      return parseInput(new Uint8Array(input as Uint8Array), options, field);
    return input;
  }
  let text: string;
  try {
    text = typeof input === "string" ? input : DECODER.decode(input);
  } catch {
    return refuse("malformed", field);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse("malformed", field);
  }
  if (options.verify === "stored") {
    let canonical: string;
    try {
      canonical = canonicalJsonText(value);
    } catch {
      return refuse("malformed", field);
    }
    if (canonical !== text) refuse("noncanonical", field);
  }
  return value;
}

/** @internal Decode the embedded wire module once and check it against `moduleId` and `body`. */
function decodeUnitModule(unit: Omit<UnitHeader, "path">): NormNode {
  const wireModule = unit.module;
  if (typeof wireModule !== "object" || wireModule === null || Array.isArray(wireModule))
    refuse("malformed", "module");
  let node: NormNode;
  try {
    node = decode(wireModule as WireModule);
  } catch (error) {
    if (error instanceof NfWireVersionError)
      return refuse("unsupported-abi", "module.nfWireVersion");
    if (error instanceof IrError) return refuse("malformed", "module");
    throw error;
  }
  checkUnitModule(node, unit);
  return node;
}

/** @internal `node` is the module `moduleId` names, and `body` indexes its statements. */
export function checkUnitModule(node: NormNode, unit: Pick<NfUnitV1, "moduleId" | "body">): void {
  if (node.id !== unit.moduleId) refuse("id-mismatch", "moduleId");
  if (node.kind !== "Module") refuse("malformed", "module");
  const count = moduleStatements(node).length;
  unit.body.forEach((index, position) => {
    if (index >= count) refuse("malformed", `body[${position}]`);
  });
}

/** @internal Decode a parsed unit value (structure, module, `moduleId`, wire site rows). */
export function decodeUnitValue(value: unknown): DecodedNfUnitV1 {
  let node: NormNode | undefined;
  const unit = ownUnit(
    value,
    (sites, header) => expandSiteRows(sites, (node = decodeUnitModule(header)), header.path),
    true,
  );
  return Object.freeze({ unit, node: node! });
}

// ── Public codecs ───────────────────────────────────────────────────────────

/**
 * Canonical JSON bytes of `unit`: the id preimage (`nfUnitIdOf`), the stored file and the HTTP body.
 * Keyed rows are written in canonical order and site rows in wire form. Refuses a value the decoder
 * would refuse on structure. `node` is the unit's module NF as the issuer holds it (`moduleId` is
 * its id); the embedded wire module is `encode(node)`.
 */
export function encodeNfUnitV1(unit: NfUnitV1, node: NormNode): Uint8Array {
  let canonical: NfUnitV1;
  try {
    canonical = canonicalUnitOrder(unit);
  } catch (error) {
    if (error instanceof NfUnitError) throw error;
    return refuse("malformed", "unit");
  }
  const owned = ownUnit(canonical, fullSiteRows, false);
  if (node.id !== owned.moduleId) refuse("id-mismatch", "moduleId");
  return canonicalJsonBytes({
    ...owned,
    module: encode(node),
    sites: wireSiteRows(owned.sites, node, owned.path),
  });
}

/**
 * @internal The bytes of a unit already in canonical owned form (decoded or delta-built), written
 * without the encoder's checks. Only for comparison with bytes the encoder produced: equal bytes
 * are that encoder's output.
 */
export function nfUnitBytesV1(unit: NfUnitV1, node: NormNode): Uint8Array {
  return canonicalJsonBytes({
    ...unit,
    module: encode(node),
    sites: wireSiteRowsOf(unit.sites, unit.path),
  });
}

/** Decode bytes, JSON text or a parsed value into a unit and its module NF. */
export function decodeNfUnitV1(
  input: Uint8Array | string | object,
  options: NfDecodeOptionsV1,
): DecodedNfUnitV1 {
  return decodeUnitValue(parseInput(input, options, "unit"));
}

/**
 * Encodings this module produced, with their binding parts, by the record value: the value given
 * (when deeply frozen) and the owned record.
 */
const ENCODED_RECORDS = new WeakMap<
  object,
  {
    readonly encoded: EncodedNfRecordV1;
    readonly record: NfRecordV1;
    readonly bindings: EncodedBindingPartsV1;
  }
>();

/**
 * @internal `record` validated in canonical row order, its stored root bytes (canonical JSON with
 * `bindingParts` in place of `hostBindings`) and its host-binding parts. Rows `previous`'s encoding
 * owned are neither validated nor encoded again (`ownNfRecord`, `recordPartText`); `fresh` is
 * what was encoded afresh.
 */
export function ownedNfRecordBytes(
  record: NfRecordV1,
  field = "record",
  previous?: EncodedBindingPartsV1,
): {
  readonly record: NfRecordV1;
  readonly bytes: Uint8Array;
  readonly parts: ReadonlyMap<`b3:${string}`, Uint8Array>;
  readonly bindings: EncodedBindingPartsV1;
  readonly fresh: number;
} {
  let canonical: NfRecordV1;
  try {
    canonical = canonicalRecordOrder(record);
  } catch (error) {
    if (error instanceof NfUnitError) throw error;
    return refuse("malformed", field);
  }
  const owned = ownNfRecord(canonical, field, true);
  encodedRecordBytes = 0;
  const bindings = encodedBindingParts(owned.hostBindings, field, previous);
  const bytes = recordRootBytes(owned, bindings.refs);
  return { record: owned, bytes, parts: bindings.parts, bindings, fresh: encodedRecordBytes };
}

/** The host-binding parts of each record a successor delta rebuilt (`rebuiltNfRecordBytesV1`). */
const REBUILT_PARTS = new WeakMap<NfRecordV1, EncodedBindingPartsV1>();

/**
 * @internal {@link ownedNfRecordBytes} of `record`, the record a successor delta made of `basis`.
 * A module whose host-binding rows equal its rows in `basis` takes `basis`'s part when `basis` was
 * rebuilt or encoded here, so only the changed modules' parts are encoded and hashed again. A part
 * is reused only at equal rows, so the bytes are those a cold encoding gives; rows are frozen
 * (`ownHostBinding`), so a kept part cannot go stale.
 */
export function rebuiltNfRecordBytesV1(
  record: NfRecordV1,
  basis: NfRecordV1,
  field: string,
): ReturnType<typeof ownedNfRecordBytes> {
  const owned = ownedNfRecordBytes(
    record,
    field,
    REBUILT_PARTS.get(basis) ?? ENCODED_RECORDS.get(basis)?.bindings,
  );
  REBUILT_PARTS.set(owned.record, owned.bindings);
  return owned;
}

/**
 * The stored form of `record`, and the record as validated (`ownNfRecord`, deeply frozen, equal to
 * `record`): its root bytes (the id preimage, `nfRecordIdOf`, and the stored file) and one
 * host-binding part per module the root names by content id. The result is the same object for the
 * same `record` value; its arrays must never be written. A module whose host-binding rows equal
 * `previous`'s (a record encoded here) keeps its part. A successor that holds `previous`'s owned
 * rows (built from the owned record this returned for it) validates and encodes only its other
 * rows; the root is written from each part's kept text (`recordRootBytes`). `fresh` counts the
 * bytes encoded afresh (none for a record encoded before).
 */
export function encodeOwnedNfRecordV1(
  record: NfRecordV1,
  previous?: NfRecordV1,
): {
  readonly record: NfRecordV1;
  readonly encoded: EncodedNfRecordV1;
  readonly fresh: number;
} {
  const known = ENCODED_RECORDS.get(record);
  if (known !== undefined) return { ...known, fresh: 0 };
  const before = previous === undefined ? undefined : ENCODED_RECORDS.get(previous)?.bindings;
  const owned = ownedNfRecordBytes(record, "record", before);
  const entry = Object.freeze({
    encoded: Object.freeze({ bytes: owned.bytes, parts: owned.parts }),
    record: owned.record,
    bindings: owned.bindings,
  });
  ENCODED_RECORDS.set(owned.record, entry);
  // Only a deeply frozen record keeps its encoding: a mutable one could change after encoding.
  if (deeplyFrozen(record)) ENCODED_RECORDS.set(record, entry);
  return { ...entry, fresh: owned.fresh };
}

/** The stored form of `record` ({@link encodeOwnedNfRecordV1}). */
export function encodeNfRecordWithPartsV1(
  record: NfRecordV1,
  previous?: NfRecordV1,
): EncodedNfRecordV1 {
  return encodeOwnedNfRecordV1(record, previous).encoded;
}

/** Values seen deeply frozen; a frozen value stays frozen. */
const DEEPLY_FROZEN = new WeakSet<object>();
/** @internal Whether `value` and everything it holds is frozen (memoized). */
export function deeplyFrozen(value: unknown): boolean {
  if (value === null || typeof value !== "object") return true;
  if (DEEPLY_FROZEN.has(value)) return true;
  if (!Object.isFrozen(value) || ArrayBuffer.isView(value)) return false;
  for (const child of Object.values(value)) if (!deeplyFrozen(child)) return false;
  DEEPLY_FROZEN.add(value);
  return true;
}

/** The root bytes of `record` (see {@link encodeNfRecordWithPartsV1}). */
export function encodeNfRecordV1(record: NfRecordV1): Uint8Array {
  return encodeNfRecordWithPartsV1(record).bytes;
}

/** What a stored root names by id: its units and its host-binding parts. */
export interface NfRecordRootRefsV1 {
  readonly units: readonly NfUnitId[];
  readonly bindingParts: readonly NfRecordBindingPartRefV1[];
}

/**
 * The units and host-binding parts a stored root names, without reading them: what a reader
 * fetches in one round before it decodes the record. Structure only; {@link decodeNfRecordV1}
 * checks the rest.
 */
export function nfRecordRootRefsV1(
  input: Uint8Array | string | object,
  options: NfDecodeOptionsV1,
): NfRecordRootRefsV1 {
  const value = parseInput(input, options, "record");
  const row = rec(value, RECORD_ROOT_KEYS, RECORD_OPTIONAL_KEYS, "record");
  return Object.freeze({
    units: arr(row.units, "record.units", (item, at) => {
      const ref = rec(item, ["path", "unitId"], [], at);
      return b3(ref.unitId, `${at}.unitId`) as NfUnitId;
    }),
    bindingParts: arr(row.bindingParts, "record.bindingParts", (item, at) => {
      const ref = rec(item, ["path", "partId"], [], at);
      return Object.freeze({
        path: path(ref.path, `${at}.path`),
        partId: b3(ref.partId, `${at}.partId`),
      });
    }),
  });
}

/** @internal A parsed stored root value expanded with its parts and validated. */
export function decodeNfRecordRootValueV1(
  value: unknown,
  options: NfDecodeOptionsV1,
  parts: NfRecordPartReaderV1 | undefined,
  field = "record",
): NfRecordV1 {
  return ownNfRecord(expandNfRecordRoot(value, parts, options.verify, field), field);
}

/**
 * Decode a stored record: its root (bytes, JSON text or a parsed root value) and the parts it names,
 * read through `parts`. An in-process record value (with `hostBindings`) is accepted as an object
 * and needs no parts.
 */
export function decodeNfRecordV1(
  input: Uint8Array | string | object,
  options: NfDecodeOptionsV1,
  parts?: NfRecordPartReaderV1,
): NfRecordV1 {
  const value = parseInput(input, options, "record");
  const inMemory =
    typeof input === "object" &&
    !(input instanceof Uint8Array) &&
    typeof value === "object" &&
    value !== null &&
    Object.hasOwn(value, "hostBindings");
  return ownNfRecord(inMemory ? value : expandNfRecordRoot(value, parts, options.verify, "record"));
}
